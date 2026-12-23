// 视觉轨 ⑤ 桌面端入口：仅承载 WebView 窗口，加载经 scripts/prepare-frontend.mjs 组装的内置 Web Runtime 产物
// （viewer/dist + runtime-config.json（dt-runtime-config@1），无需任何 IPC / 系统权限）。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("启动 OpenDigitalTwinStudio 桌面端失败");
}
