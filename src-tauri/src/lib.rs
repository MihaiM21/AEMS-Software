use serde::Serialize;
use serialport::SerialPort;
use std::io::Read;
use std::sync::Mutex;
use std::time::Duration;

#[derive(Default)]
struct SerialState {
    port: Mutex<Option<Box<dyn SerialPort>>>,
}

#[derive(Serialize)]
struct SerialPortEntry {
    name: String,
}

#[tauri::command]
fn list_serial_ports() -> Result<Vec<SerialPortEntry>, String> {
    serialport::available_ports()
        .map(|ports| {
            ports
                .into_iter()
                .map(|p| SerialPortEntry { name: p.port_name })
                .collect::<Vec<_>>()
        })
        .map_err(|e| format!("Failed to list COM ports: {e}"))
}

#[tauri::command]
fn connect_serial_port(
    state: tauri::State<'_, SerialState>,
    port_name: String,
    baud_rate: u32,
) -> Result<(), String> {
    let port = serialport::new(port_name, baud_rate)
        .timeout(Duration::from_millis(50))
        .open()
        .map_err(|e| format!("Failed to open serial port: {e}"))?;

    let mut guard = state
        .port
        .lock()
        .map_err(|_| "Failed to access serial state".to_string())?;
    *guard = Some(port);
    Ok(())
}

#[tauri::command]
fn disconnect_serial_port(state: tauri::State<'_, SerialState>) -> Result<(), String> {
    let mut guard = state
        .port
        .lock()
        .map_err(|_| "Failed to access serial state".to_string())?;
    *guard = None;
    Ok(())
}

#[tauri::command]
fn read_serial_data(state: tauri::State<'_, SerialState>) -> Result<String, String> {
    let mut guard = state
        .port
        .lock()
        .map_err(|_| "Failed to access serial state".to_string())?;

    let Some(port) = guard.as_mut() else {
        return Ok(String::new());
    };

    let mut buffer = [0_u8; 1024];
    match port.read(&mut buffer) {
        Ok(bytes_read) => Ok(String::from_utf8_lossy(&buffer[..bytes_read]).to_string()),
        Err(e)
            if e.kind() == std::io::ErrorKind::TimedOut
                || e.kind() == std::io::ErrorKind::WouldBlock =>
        {
            Ok(String::new())
        }
        Err(e) => Err(format!("Failed to read serial data: {e}")),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(SerialState::default())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            list_serial_ports,
            connect_serial_port,
            disconnect_serial_port,
            read_serial_data
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
