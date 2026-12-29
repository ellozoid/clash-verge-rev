//! Discovery is explicit, read-only and local. No shortcut is launched or resolved interactively.
#[tauri::command]
#[specta::specta]
pub async fn discover_apps() -> Result<String, String> {
    #[cfg(windows)]
    {
        tokio::task::spawn_blocking(windows_apps::discover)
            .await
            .map_err(|_| "Windows inventory worker stopped".to_owned())?
    }
    #[cfg(not(windows))]
    Err("Application discovery requires Windows".to_owned())
}

#[cfg(windows)]
mod windows_apps {
    use base64::prelude::*;
    use quick_xml::{Reader, events::Event};
    use serde::Serialize;
    use std::{
        collections::BTreeMap,
        env, fs,
        mem::size_of,
        path::{Path, PathBuf},
        sync::Mutex,
        time::{Duration, Instant},
    };
    use windows::{
        Win32::{
            Foundation::CloseHandle,
            Graphics::Gdi::*,
            System::{
                Com::{
                    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance,
                    CoInitializeEx, CoUninitialize, IPersistFile, STGM_READ,
                },
                Diagnostics::ToolHelp::*,
                Threading::{
                    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
                    QueryFullProcessImageNameW,
                },
            },
            UI::{
                Shell::{ExtractIconExW, IShellLinkW, ShellLink},
                WindowsAndMessaging::{DI_NORMAL, DestroyIcon, DrawIconEx, HICON},
            },
        },
        core::{HSTRING, Interface, PWSTR},
    };
    use winreg::{RegKey, enums::*};

    #[derive(Serialize, Clone)]
    struct App {
        name: String,
        path: String,
        running: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        parent: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        icon: Option<String>,
    }
    type Apps = BTreeMap<String, App>;
    static INVENTORY: Mutex<Option<(Instant, Apps)>> = Mutex::new(None);

    fn local(path: &Path) -> bool {
        path.is_absolute()
            && path
                .to_str()
                .is_some_and(|s| s.as_bytes().get(1) == Some(&b':') && !s.contains('\0'))
    }

    fn add(apps: &mut Apps, path: &Path, label: &str) -> Option<String> {
        if !local(path) || !path.extension()?.eq_ignore_ascii_case("exe") {
            return None;
        }
        let key = path.to_str()?.to_lowercase();
        if !apps.contains_key(&key) {
            if !path.is_file() {
                return None;
            }
            let stem = path.file_stem()?.to_str()?;
            let label = if label.is_empty()
                || label.starts_with('@')
                || label.starts_with("ms-resource:")
            {
                stem
            } else {
                label
            };
            apps.insert(
                key.clone(),
                App {
                    name: label.into(),
                    path: path.to_str()?.into(),
                    running: false,
                    parent: None,
                    icon: icon(path),
                },
            );
        }
        Some(key)
    }

    fn running(apps: &mut Apps) -> Result<(), String> {
        let mut observed = BTreeMap::new();
        // SAFETY: handles are owned here, the snapshot and image buffers outlive each call.
        unsafe {
            let snapshot =
                CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).map_err(|e| e.to_string())?;
            let mut item = PROCESSENTRY32W {
                dwSize: size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            let mut next = Process32FirstW(snapshot, &mut item);
            let mut buffer = vec![0u16; 32768];
            while next.is_ok() {
                if let Ok(handle) =
                    OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, item.th32ProcessID)
                {
                    let mut size = buffer.len() as u32;
                    let result = QueryFullProcessImageNameW(
                        handle,
                        PROCESS_NAME_WIN32,
                        PWSTR(buffer.as_mut_ptr()),
                        &mut size,
                    );
                    let _ = CloseHandle(handle);
                    if result.is_ok() {
                        observed.insert(
                            item.th32ProcessID,
                            (
                                String::from_utf16_lossy(&buffer[..size as usize]),
                                item.th32ParentProcessID,
                            ),
                        );
                    }
                }
                next = Process32NextW(snapshot, &mut item);
            }
            let _ = CloseHandle(snapshot);
        }
        for (path, pid) in observed.values() {
            if let Some(key) = add(apps, Path::new(path), "")
                && let Some(app) = apps.get_mut(&key)
            {
                app.running = true;
                if let Some((parent, _)) = observed.get(pid)
                    && !parent.eq_ignore_ascii_case(path)
                {
                    app.parent = Some(parent.clone());
                }
            }
        }
        Ok(())
    }

    fn shortcut(path: &Path) -> Option<PathBuf> {
        // SAFETY: the scanning thread initialized COM. GetPath writes only to the supplied slice.
        unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
            let file: IPersistFile = link.cast().ok()?;
            file.Load(&HSTRING::from(path.as_os_str()), STGM_READ)
                .ok()?;
            let mut path = vec![0; 32768];
            link.GetPath(&mut path, std::ptr::null_mut(), 0).ok()?;
            Some(String::from_utf16_lossy(&path[..path.iter().position(|v| *v == 0)?]).into())
        }
    }

    fn start_menu(apps: &mut Apps, dir: &Path, depth: u8) {
        if depth == 0 || !local(dir) {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if kind.is_dir() {
                start_menu(apps, &path, depth - 1);
            } else if kind.is_file()
                && path
                    .extension()
                    .is_some_and(|s| s.eq_ignore_ascii_case("lnk"))
                && let Some(target) = shortcut(&path)
            {
                let name = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or_default();
                if target
                    .file_name()
                    .is_some_and(|s| s.eq_ignore_ascii_case("update.exe"))
                {
                    if let Some(root) = target.parent() {
                        squirrel(apps, root);
                    }
                    continue;
                }
                add(apps, &target, name);
            }
        }
    }

    // Squirrel shortcuts point to Update.exe. Only offer the executable in a versioned folder.
    fn squirrel(apps: &mut Apps, root: &Path) {
        if !local(root) {
            return;
        }
        let Some(stem) = root.file_name().and_then(|v| v.to_str()) else {
            return;
        };
        let Ok(entries) = fs::read_dir(root) else {
            return;
        };
        for dir in entries
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("app-"))
        {
            add(apps, &dir.path().join(format!("{stem}.exe")), stem);
        }
    }

    fn manifest(apps: &mut Apps, root: &Path, name: &str) {
        if !local(root) {
            return;
        }
        let Ok(mut xml) = Reader::from_file(root.join("AppxManifest.xml")) else {
            return;
        };
        let mut buf = Vec::new();
        loop {
            match xml.read_event_into(&mut buf) {
                Ok(Event::Start(e) | Event::Empty(e))
                    if e.local_name().as_ref() == "Application" =>
                {
                    if let Ok(Some(value)) = e.try_get_attribute("Executable")
                        && let Ok(exe) = value.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                    {
                        let path = Path::new(exe.as_ref());
                        if path
                            .components()
                            .all(|c| matches!(c, std::path::Component::Normal(_)))
                        {
                            add(apps, &root.join(path), name);
                        }
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
            buf.clear();
        }
    }

    fn registry(apps: &mut Apps) {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let machine = RegKey::predef(HKEY_LOCAL_MACHINE);
        for hive in [&user, &machine] {
            for view in [KEY_WOW64_32KEY, KEY_WOW64_64KEY] {
                for (location, value) in [
                    (r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths", ""),
                    (
                        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
                        "DisplayIcon",
                    ),
                ] {
                    let Ok(parent) = hive.open_subkey_with_flags(location, KEY_READ | view) else {
                        continue;
                    };
                    for id in parent.enum_keys().flatten() {
                        let Ok(key) = parent.open_subkey_with_flags(id, KEY_READ | view) else {
                            continue;
                        };
                        let Ok(raw) = key.get_value::<String, _>(value) else {
                            continue;
                        };
                        let name = key
                            .get_value::<String, _>("DisplayName")
                            .unwrap_or_default();
                        let file = raw
                            .rsplit_once(',')
                            .filter(|(_, index)| index.trim().parse::<i32>().is_ok())
                            .map_or(raw.as_str(), |(path, _)| path);
                        add(apps, Path::new(file.trim().trim_matches('"')), &name);
                    }
                }
            }
        }
        if let Ok(parent)=user.open_subkey(r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages") {
            for id in parent.enum_keys().flatten() {
                if let Ok(key)=parent.open_subkey(id)
                    && let Ok(root)=key.get_value::<String,_>("PackageRootFolder") {
                    let name=key.get_value::<String,_>("DisplayName").unwrap_or_default();
                    manifest(apps,Path::new(&root),&name);
                }
            }
        }
    }

    fn installed() -> Apps {
        let mut apps = Apps::new();
        // SAFETY: pair every successful initialization (including S_FALSE) on this thread.
        if unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok() {
            for base in ["APPDATA", "ProgramData"] {
                if let Some(root) = env::var_os(base) {
                    start_menu(
                        &mut apps,
                        &PathBuf::from(root).join(r"Microsoft\Windows\Start Menu\Programs"),
                        10,
                    );
                }
            }
            unsafe {
                CoUninitialize();
            }
        }
        registry(&mut apps);
        if let Some(local) = env::var_os("LOCALAPPDATA") {
            for flavor in ["Discord", "DiscordPTB", "DiscordCanary"] {
                squirrel(&mut apps, &Path::new(&local).join(flavor));
            }
        }
        apps
    }

    fn icon(path: &Path) -> Option<String> {
        // SAFETY: ExtractIconEx creates one owned icon. The DIB pointer remains valid until
        // DeleteObject, after GdiFlush and the copy. Restore the original DC before deletion.
        unsafe {
            let mut icon = HICON::default();
            if ExtractIconExW(
                &HSTRING::from(path.as_os_str()),
                0,
                Some(&mut icon),
                None,
                1,
            ) != 1
                || icon.is_invalid()
            {
                return None;
            }
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: 40,
                    biWidth: 32,
                    biHeight: 32,
                    biPlanes: 1,
                    biBitCount: 32,
                    ..Default::default()
                },
                ..Default::default()
            };
            let dc = CreateCompatibleDC(None);
            let mut bits = std::ptr::null_mut();
            let mut result = None;
            if !dc.is_invalid()
                && let Ok(bitmap) =
                    CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0)
            {
                let old = SelectObject(dc, bitmap.into());
                if !old.is_invalid() && !bits.is_null() {
                    bits.write_bytes(0, 4096);
                    if DrawIconEx(dc, 0, 0, icon, 32, 32, 0, None, DI_NORMAL).is_ok()
                        && GdiFlush().as_bool()
                    {
                        result = Some(ico_url(std::slice::from_raw_parts(bits.cast::<u8>(), 4096)));
                    }
                    SelectObject(dc, old);
                }
                let _ = DeleteObject(bitmap.into());
            }
            if !dc.is_invalid() {
                let _ = DeleteDC(dc);
            }
            let _ = DestroyIcon(icon);
            result
        }
    }

    fn ico_url(pixels: &[u8]) -> String {
        // One 32x32 BGRA DIB plus 1-bit AND mask, height includes both.
        let mut bytes = vec![0, 0, 1, 0, 1, 0, 32, 32, 0, 0, 1, 0, 32, 0];
        bytes.extend(4264u32.to_le_bytes());
        bytes.extend(22u32.to_le_bytes());
        bytes.extend([40, 0, 0, 0, 32, 0, 0, 0, 64, 0, 0, 0, 1, 0, 32, 0]);
        bytes.resize(62, 0);
        bytes.extend(pixels);
        bytes.resize(4286, 0);
        format!("data:image/x-icon;base64,{}", BASE64_STANDARD.encode(bytes))
    }

    pub(super) fn discover() -> Result<String, String> {
        let mut cache = INVENTORY
            .lock()
            .map_err(|_| "Inventory unavailable".to_owned())?;
        if cache
            .as_ref()
            .is_none_or(|(time, _)| time.elapsed() >= Duration::from_secs(60))
        {
            *cache = Some((Instant::now(), installed()));
        }
        let mut apps = cache
            .as_ref()
            .map(|(_, list)| list.clone())
            .unwrap_or_default();
        drop(cache);
        running(&mut apps)?;
        serde_json::to_string(&apps.values().collect::<Vec<_>>()).map_err(|e| e.to_string())
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn reject_remote_and_relative_paths() {
            assert!(!local(Path::new(r"\\server\share\app.exe")));
            assert!(!local(Path::new("app.exe")));
            assert!(local(Path::new(r"C:\Apps\app.exe")));
        }

        #[test]
        fn inventory_finds_current_process_and_deduplicates_case()
        -> Result<(), Box<dyn std::error::Error>> {
            let mut apps = Apps::new();
            let path = env::current_exe()?;
            add(&mut apps, &path, "test");
            add(
                &mut apps,
                Path::new(&path.to_string_lossy().to_uppercase()),
                "duplicate",
            );
            assert_eq!(apps.len(), 1);
            running(&mut apps)?;
            assert!(apps.values().any(|a| a.name == "test" && a.running));
            Ok(())
        }
    }
}
