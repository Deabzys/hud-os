use serde::Serialize;
use sysinfo::{Pid, System};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfo {
    pub pid: u32,
    pub name: String,
    pub memory_mb: u64,
    pub cpu_percent: f32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryOptimizationResult {
    pub before_free_mb: u64,
    pub after_free_mb: u64,
    pub processes_cleared: u32,
}

fn protected_process(name: &str, pid: u32) -> bool {
    if pid == 0 || pid == 4 || pid == std::process::id() {
        return true;
    }

    matches!(
        name.to_ascii_lowercase().as_str(),
        "system"
            | "registry"
            | "smss.exe"
            | "csrss.exe"
            | "wininit.exe"
            | "services.exe"
            | "lsass.exe"
            | "winlogon.exe"
            | "svchost.exe"
            | "fontdrvhost.exe"
            | "dwm.exe"
            | "hud-os.exe"
    )
}

pub fn list_processes_impl(sort_by: &str) -> Vec<ProcessInfo> {
    let system = System::new_all();
    let mut processes = system
        .processes()
        .iter()
        .map(|(pid, process)| ProcessInfo {
            pid: pid.as_u32(),
            name: process.name().to_string_lossy().into_owned(),
            memory_mb: process.memory() / (1024 * 1024),
            cpu_percent: process.cpu_usage(),
        })
        .collect::<Vec<_>>();

    if sort_by.eq_ignore_ascii_case("cpu") {
        processes.sort_by(|left, right| {
            right
                .cpu_percent
                .partial_cmp(&left.cpu_percent)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
    } else {
        processes.sort_by(|left, right| right.memory_mb.cmp(&left.memory_mb));
    }
    processes
}

pub fn kill_process_impl(pid: u32) -> Result<(), String> {
    let system = System::new_all();
    let process_id = Pid::from_u32(pid);
    let process = system
        .process(process_id)
        .ok_or_else(|| format!("O processo {pid} não está mais ativo."))?;
    let name = process.name().to_string_lossy().into_owned();
    if protected_process(&name, pid) {
        return Err(format!("O processo {name} (PID {pid}) está protegido."));
    }
    if !process.kill() {
        return Err(format!("Não foi possível encerrar {name} (PID {pid})."));
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn empty_working_set(pid: u32) -> bool {
    use windows::Win32::{
        Foundation::CloseHandle,
        System::{
            ProcessStatus::EmptyWorkingSet,
            Threading::{OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_SET_QUOTA},
        },
    };

    let Ok(handle) =
        (unsafe { OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA, false, pid) })
    else {
        return false;
    };
    let cleared = unsafe { EmptyWorkingSet(handle).is_ok() };
    let _ = unsafe { CloseHandle(handle) };
    cleared
}

#[cfg(not(target_os = "windows"))]
fn empty_working_set(_pid: u32) -> bool {
    false
}

pub fn optimize_memory_impl() -> Result<MemoryOptimizationResult, String> {
    #[cfg(not(target_os = "windows"))]
    {
        return Err("A otimização de working set está disponível somente no Windows.".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let system = System::new_all();
        let before_free_mb = system.available_memory() / (1024 * 1024);
        let mut processes_cleared = 0_u32;

        for (pid, process) in system.processes() {
            let process_id = pid.as_u32();
            let name = process.name().to_string_lossy();
            if protected_process(&name, process_id) {
                continue;
            }
            if empty_working_set(process_id) {
                processes_cleared += 1;
            }
        }

        std::thread::sleep(std::time::Duration::from_millis(250));
        let mut after = System::new();
        after.refresh_memory();
        Ok(MemoryOptimizationResult {
            before_free_mb,
            after_free_mb: after.available_memory() / (1024 * 1024),
            processes_cleared,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::protected_process;

    #[test]
    fn protects_system_and_current_processes() {
        assert!(protected_process("System", 4));
        assert!(protected_process("explorer.exe", std::process::id()));
        assert!(!protected_process("notepad.exe", 45_123));
    }
}
