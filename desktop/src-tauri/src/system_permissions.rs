use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PermissionItem {
    pub id: String,
    pub name: String,
    pub description: String,
    pub level: String,
    pub granted: Option<bool>,
    pub restart_required: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PermissionSnapshot {
    pub platform: String,
    pub supported: bool,
    pub note: String,
    pub items: Vec<PermissionItem>,
}

pub fn macos_settings_url(key: &str) -> Option<&'static str> {
    match key {
        "full_disk_access" => {
            Some("x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles")
        }
        "notifications" => Some("x-apple.systempreferences:com.apple.preference.notifications"),
        "accessibility" => {
            Some("x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility")
        }
        "screen_recording" => {
            Some("x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture")
        }
        _ => None,
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;
    use std::fs::File;
    use std::io::ErrorKind;
    use std::path::PathBuf;
    use std::ptr;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFBooleanTrue: *const c_void;
        static kCFTypeDictionaryKeyCallBacks: c_void;
        static kCFTypeDictionaryValueCallBacks: c_void;
        fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> *const c_void;
        fn CFRelease(cf: *const c_void);
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        static kAXTrustedCheckOptionPrompt: *const c_void;
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }

    /// Zero-popup Full Disk Access probe: checking read-open on user TCC.db (or
    /// fallback protected paths) returns PermissionDenied without triggering any
    /// macOS privacy prompt when Full Disk Access is not granted.
    pub fn check_full_disk_access() -> Option<bool> {
        let home = std::env::var_os("HOME").map(PathBuf::from)?;
        let probes = [
            home.join("Library/Application Support/com.apple.TCC/TCC.db"),
            home.join("Library/Safari/Bookmarks.plist"),
            home.join("Library/Safari/CloudTabs.db"),
        ];
        for path in probes {
            match File::open(&path) {
                Ok(_) => return Some(true),
                Err(err) if err.kind() == ErrorKind::PermissionDenied => return Some(false),
                Err(_) => continue,
            }
        }
        // Fallback: system TCC.db is always present on macOS and requires FDA.
        match File::open("/Library/Application Support/com.apple.TCC/TCC.db") {
            Ok(_) => Some(true),
            Err(err) if err.kind() == ErrorKind::PermissionDenied => Some(false),
            Err(_) => None,
        }
    }

    pub fn check_accessibility() -> bool {
        // SAFETY: Standard ApplicationServices C API with no pointer arguments.
        unsafe { AXIsProcessTrusted() }
    }

    /// Registers the running signed app bundle with macOS Accessibility TCC and
    /// prompts the native grant sheet when not yet trusted.
    pub fn request_accessibility_prompt() -> bool {
        // SAFETY: Creates a 1-entry CFDictionary { kAXTrustedCheckOptionPrompt: kCFBooleanTrue },
        // passes it to AXIsProcessTrustedWithOptions, and releases it before returning.
        unsafe {
            let keys = [kAXTrustedCheckOptionPrompt];
            let values = [kCFBooleanTrue];
            let dict = CFDictionaryCreate(
                ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                &kCFTypeDictionaryKeyCallBacks as *const c_void,
                &kCFTypeDictionaryValueCallBacks as *const c_void,
            );
            let trusted = AXIsProcessTrustedWithOptions(dict);
            if !dict.is_null() {
                CFRelease(dict);
            }
            trusted
        }
    }

    pub fn check_screen_recording() -> bool {
        // SAFETY: Standard CoreGraphics C API (macOS 10.15+) with no pointer arguments.
        unsafe { CGPreflightScreenCaptureAccess() }
    }

    pub fn request_screen_recording_prompt() -> bool {
        // SAFETY: Standard CoreGraphics C API (macOS 10.15+) with no pointer arguments.
        unsafe { CGRequestScreenCaptureAccess() }
    }
}

pub fn build_macos_snapshot(
    full_disk: Option<bool>,
    notifications: Option<bool>,
    accessibility: bool,
    screen_recording: bool,
) -> PermissionSnapshot {
    PermissionSnapshot {
        platform: "macos".to_owned(),
        supported: true,
        note: "开启完全磁盘访问权限后，自动发现本机目录及跨仓分析执行不再反复弹系统确认框。".to_owned(),
        items: vec![
            PermissionItem {
                id: "full_disk_access".to_owned(),
                name: "完全磁盘访问权限".to_owned(),
                description: "自动发现本机文件夹、读取并协作多目录仓库，避免反复弹出文件夹授权框。".to_owned(),
                level: "required".to_owned(),
                granted: full_disk,
                restart_required: true,
            },
            PermissionItem {
                id: "notifications".to_owned(),
                name: "系统通知".to_owned(),
                description: "后台 AI 任务完成或需要你介入决定时发送桌面提醒。".to_owned(),
                level: "recommended".to_owned(),
                granted: notifications,
                restart_required: false,
            },
            PermissionItem {
                id: "accessibility".to_owned(),
                name: "辅助功能".to_owned(),
                description: "按需开启：用于全局快捷键与原生桌面应用自动化操作。".to_owned(),
                level: "optional".to_owned(),
                granted: Some(accessibility),
                restart_required: false,
            },
            PermissionItem {
                id: "screen_recording".to_owned(),
                name: "屏幕录制".to_owned(),
                description: "按需开启：允许 AI 截取并查看桌面画面进行界面诊断与验收。".to_owned(),
                level: "optional".to_owned(),
                granted: Some(screen_recording),
                restart_required: true,
            },
        ],
    }
}

pub fn snapshot(notifications_granted: Option<bool>) -> PermissionSnapshot {
    #[cfg(target_os = "macos")]
    {
        return build_macos_snapshot(
            macos::check_full_disk_access(),
            notifications_granted,
            macos::check_accessibility(),
            macos::check_screen_recording(),
        );
    }
    #[cfg(target_os = "windows")]
    {
        let _ = notifications_granted;
        return PermissionSnapshot {
            platform: "windows".to_owned(),
            supported: false,
            note: "Windows 标准用户默认可直接读写用户目录与数据盘，无需管理员权限（保持标准权限也可确保拖拽文件正常生效）。".to_owned(),
            items: Vec::new(),
        };
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = notifications_granted;
        PermissionSnapshot {
            platform: std::env::consts::OS.to_owned(),
            supported: false,
            note: String::new(),
            items: Vec::new(),
        }
    }
}

pub fn open_settings_pane(key: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let url = macos_settings_url(key).ok_or_else(|| "不支持的系统权限项".to_owned())?;
        if key == "accessibility" {
            let _ = macos::request_accessibility_prompt();
        } else if key == "screen_recording" {
            let _ = macos::request_screen_recording_prompt();
        }
        let status = std::process::Command::new("/usr/bin/open")
            .arg(url)
            .status()
            .map_err(|error| error.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("无法打开系统设置".to_owned())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = key;
        Err("当前系统无需手动跳转隐私权限页".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whitelists_only_known_macos_permission_keys() {
        assert_eq!(
            macos_settings_url("full_disk_access"),
            Some("x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles")
        );
        assert_eq!(
            macos_settings_url("notifications"),
            Some("x-apple.systempreferences:com.apple.preference.notifications")
        );
        assert_eq!(
            macos_settings_url("accessibility"),
            Some("x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility")
        );
        assert_eq!(
            macos_settings_url("screen_recording"),
            Some("x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture")
        );
        assert_eq!(macos_settings_url("arbitrary"), None);
        assert_eq!(macos_settings_url("https://evil.example"), None);
    }

    #[test]
    fn builds_ordered_macos_permission_snapshot() {
        let snap = build_macos_snapshot(Some(false), Some(true), false, false);
        assert_eq!(snap.platform, "macos");
        assert!(snap.supported);
        let ids: Vec<&str> = snap.items.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "full_disk_access",
                "notifications",
                "accessibility",
                "screen_recording"
            ]
        );
        assert_eq!(snap.items[0].granted, Some(false));
        assert_eq!(snap.items[0].level, "required");
        assert!(snap.items[0].restart_required);
        assert_eq!(snap.items[1].granted, Some(true));
    }
}
