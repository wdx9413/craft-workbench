use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug,PartialEq)]
enum Action { Open(PathBuf), Reveal(PathBuf) }

fn document(p: &Path) -> bool {
    let ext=p.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    matches!(ext.as_str(),
        "txt"|"log"|"md"|"markdown"|"rst"|"rtf"|"pdf"|"csv"|"tsv"|"json"|"yaml"|"yml"|
        "docx"|"doc"|"xlsx"|"xls"|"pptx"|"ppt"|"ods"|"odt"|"odp"|"key"|"pages"|"numbers"|
        "png"|"jpg"|"jpeg"|"gif"|"webp"|"bmp"|"heic"|"tif"|"tiff"|"avif"|
        "mp3"|"m4a"|"wav"|"aac"|"flac"|"mp4"|"mov"|"m4v"|"avi"|"webm"|"mkv")
}
fn local_path(p:&Path) -> bool {
    let value=p.to_string_lossy();
    if value.is_empty() || value.chars().any(|c|c.is_control()||matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')) {return false;}
    if value.starts_with("//")||value.starts_with(r"\\") {return false;}
    #[cfg(windows)]
    {
        if value.starts_with(['/', '\\']) {return false;}
        let tail=if p.is_absolute(){&value[2..]}else{&value};
        if tail.contains(':') {return false;}
    }
    true
}
fn resolve(root:&Path,target:&str,downloads:Option<&Path>,home:Option<&Path>)->Result<Action,String>{
    if !root.is_absolute() || !local_path(root) || !local_path(Path::new(target)){
        return Err("仅支持本机文件路径".into());
    }
    if root.symlink_metadata().map_or(true,|m|!m.is_dir()){
        return Err("项目目录已变化，请重新核对".into());
    }
    let raw=match target.strip_prefix("~/"){
        Some(rest)=>home.ok_or("无法定位用户目录")?.join(rest),
        None=>root.join(target),
    };
    if !local_path(&raw){return Err("无法识别文件路径".into());}
    let path=raw.canonicalize().map_err(|_|"文件不存在或无法访问")?;
    #[cfg(windows)]
    if !matches!(path.components().next(),Some(std::path::Component::Prefix(pre)) if matches!(pre.kind(),std::path::Prefix::VerbatimDisk(_)|std::path::Prefix::Disk(_))){
        return Err("仅支持本机磁盘".into());
    }
    let meta=path.metadata().map_err(|_|"无法读取文件信息")?;
    if !meta.is_dir()&&!meta.is_file(){return Err("此类型无法打开".into());}
    let inside=[Some(root),downloads].into_iter().flatten()
        .filter_map(|p|p.canonicalize().ok()).any(|p|path.starts_with(p));
    let bundle=path.ancestors().any(|p|p.extension().is_some_and(|s|matches!(
        s.to_string_lossy().to_ascii_lowercase().as_str(),"app"|"bundle"|"plugin"|"action"|"workflow"|"prefpane"|"pkg"|"scptd")));
    #[cfg(unix)]
    let executable={use std::os::unix::fs::PermissionsExt; meta.is_file()&&meta.permissions().mode()&0o111!=0};
    #[cfg(not(unix))]
    let executable=false;
    if inside&&!bundle&&!executable&&((meta.is_dir()&&path.extension().is_none())||
        (meta.is_file()&&document(&path))){
        Ok(Action::Open(path))
    }else{ Ok(Action::Reveal(path)) }
}

#[cfg(windows)]
fn shell_open(value:&std::ffi::OsStr)->Result<(),String>{
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::{null,null_mut};
    #[link(name="shell32")]
    extern "system" {
        fn ShellExecuteW(hwnd:*mut std::ffi::c_void,verb:*const u16,file:*const u16,
            args:*const u16,dir:*const u16,show:i32)->isize;
    }
    let verb:Vec<u16>="open".encode_utf16().chain([0]).collect();
    let name:Vec<u16>=value.encode_wide().chain([0]).collect();
    // SAFETY: Both strings are NUL-terminated and live until this synchronous
    // call returns. No command string or parameters are passed.
    let status=unsafe{ShellExecuteW(null_mut(),verb.as_ptr(),name.as_ptr(),null(),null(),1)};
    if status>32{Ok(())}else{Err("系统无法打开，请检查默认应用".into())}
}

#[cfg(not(windows))]
fn shell_open(value:&std::ffi::OsStr)->Result<(),String>{
    #[cfg(target_os="macos")]
    let launcher="/usr/bin/open";
    #[cfg(not(target_os="macos"))]
    let launcher="xdg-open";
    run(Command::new(launcher).arg(value))
}

#[cfg(not(windows))]
fn run(command:&mut Command)->Result<(),String>{
    match command.status(){
        Ok(result) if result.success()=>Ok(()),
        _=>Err("系统未能打开，请检查路径和默认应用".into())
    }
}
pub fn browser(url:&str)->Result<(),String>{
    let parsed=tauri::Url::parse(url).map_err(|_|"无效网址")?;
    if !matches!(parsed.scheme(),"https"|"http")||parsed.host_str().is_none()||
        !parsed.username().is_empty()||parsed.password().is_some()||url.chars().any(char::is_control){
        return Err("只支持不含账号密码的 HTTP 或 HTTPS 网址".into());
    }
    shell_open(parsed.as_str().as_ref())
}

pub fn open(root:PathBuf,target:String,downloads:Option<PathBuf>,home:Option<PathBuf>)->Result<bool,String>{
    let action=resolve(&root,&target,downloads.as_deref(),home.as_deref())?;
    let reveal=matches!(action,Action::Reveal(_));
    let path=match action{Action::Open(p)|Action::Reveal(p)=>p};
    #[cfg(windows)]
    let path=PathBuf::from(path.to_str().ok_or("无法显示路径")?.trim_start_matches(r"\\?\"));
    if !reveal {shell_open(path.as_os_str())?;return Ok(false);}
    #[cfg(target_os="macos")]
    run(Command::new("/usr/bin/open").arg("-R").arg(path))?;
    #[cfg(windows)]
    {
        let system=std::env::var_os("SystemRoot").ok_or("找不到系统目录")?;
        let mut child=Command::new(PathBuf::from(system).join("explorer.exe"))
            .arg("/select,").arg(path).spawn().map_err(|_|"无法定位文件")?;
        std::thread::spawn(move||{let _=child.wait();});
    }
    #[cfg(all(unix,not(target_os="macos")))]
    shell_open(path.parent().unwrap_or(&path).as_os_str())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn result_files_use_associations_only_for_local_documents(){
        let root=std::env::temp_dir().join(format!("craft-open-{}",std::process::id()));
        let project=root.join("project");
        let downloads=root.join("下载");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&downloads).unwrap();
        for name in ["文 件.PDF","clip.mov","notes.md","a.xlsx","data.csv","slides.pptx","script.command","build.exe","link.lnk","go.url"]{
            let p=project.join(name);
            std::fs::write(&p,b"fixture").unwrap();
            let expected=p.canonicalize().unwrap();
            let actual=resolve(&project,name,None,None).unwrap();
            if matches!(name,"script.command"|"build.exe"|"link.lnk"|"go.url"){
                assert_eq!(actual,Action::Reveal(expected));
            }else{assert_eq!(actual,Action::Open(expected));}
        }
        let file=downloads.join("summary.pdf");
        std::fs::write(&file,b"fixture").unwrap();
        assert!(matches!(resolve(&project,"../下载/summary.pdf",None,None),Ok(Action::Reveal(_))));
        assert!(matches!(resolve(&project,"~/下载/summary.pdf",Some(&downloads),Some(&root)),Ok(Action::Open(_))));
        std::fs::create_dir_all(project.join("Tool.app")).unwrap();
        assert!(matches!(resolve(&project,"Tool.app",None,None),Ok(Action::Reveal(_))));
        for bad in ["missing.pdf","//remote/share.txt","a\n.txt",r"\\server\report.pdf"]{
            assert!(resolve(&project,bad,None,None).is_err());
        }
        #[cfg(unix)]{
            std::os::unix::fs::symlink(&file,project.join("other.pdf")).unwrap();
            assert!(matches!(resolve(&project,"other.pdf",None,None),Ok(Action::Reveal(_))));
        }
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn unsupported_schemes_never_reach_a_launcher(){
        for value in ["file:///tmp/f.txt","javascript:foo","data:text/plain,foo","https://u*@example.org/","not a url"]{
            assert!(browser(value).is_err());
        }
    }
}
