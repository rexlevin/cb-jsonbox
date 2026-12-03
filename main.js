/**
 * cb-jsonbox — 主进程入口
 *
 * 标准 Electron APP，通过 canbox-core 注入启动：
 *   electron -r canbox-core/injection.js cb-jsonbox/
 *
 * canbox-core 负责环境初始化（统一 userData、日志）与公共服务 IPC
 *（store/db/misc），本文件负责创建窗口并加载前端页面。
 */

const { app, BrowserWindow, Menu } = require('electron');
const path = require('path');
const taskbar = require('./lib/taskbar');

// 在窗口创建前设置 AppUserModelID，保证任务栏分组与固定项能关联到本 APP。
// 该 API 仅 Windows 有效（canbox-core/env.js 已按 appId 设置过，这里用于不经 injection 直接启动的场景），
// 非 Windows 平台显式跳过，避免依赖“其它平台为 no-op”这一实现细节。
if (process.platform === 'win32') {
    app.setAppUserModelId(taskbar.appUserModelId());
}

let mainWindow = null;

function createWindow() {
    // 从 core store 读取上次窗口状态
    const CORE_PATH = global.__CANBOX_CORE_PATH__;
    const store = require(path.join(CORE_PATH, 'lib', 'store'));
    const winStateStore = store.getStore(global.__CANBOX_ENV__.appId, 'winState', path.join(global.__CANBOX_ENV__.usersPath, 'data'));
    const savedBounds = winStateStore.get('bounds');

    mainWindow = new BrowserWindow({
        width: savedBounds ? savedBounds.width : 700,
        height: savedBounds ? savedBounds.height : 500,
        x: savedBounds ? savedBounds.x : undefined,
        y: savedBounds ? savedBounds.y : undefined,
        minWidth: 350,
        minHeight: 200,
        resizable: true,
        icon: path.join(__dirname, 'logo.png'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false
        }
    });

    const isDev = process.env.NODE_ENV === 'development';
    if (isDev) {
        mainWindow.loadURL('http://localhost:5173');
        mainWindow.webContents.openDevTools({ mode: 'detach' });
    } else {
        mainWindow.loadFile(path.join(__dirname, 'build', 'index.html'));
    }

    // 窗口关闭前：保存窗口状态 + 同步保存 box 数据
    mainWindow.on('close', (event) => {
        event.preventDefault();

        // 1. 保存窗口 bounds（主进程同步写 store）
        const bounds = mainWindow.getBounds();
        winStateStore.set('bounds', bounds);

        // 2. 保存 zoom 因子（通过 executeJavaScript 读取渲染进程的当前 zoom 值）
        const zoomPromise = mainWindow.webContents.executeJavaScript(
            `window.__currentZoom || 1`
        );
        const zoomTimeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('executeJavaScript zoom timeout')), 1000)
        );

        Promise.race([zoomPromise, zoomTimeoutPromise])
            .then(zoomFactor => {
                winStateStore.set('zoom', zoomFactor);
                console.log('[cb-jsonbox] close: zoom saved:', zoomFactor);
            }).catch(err => {
                console.error('[cb-jsonbox] close: save zoom failed:', err.message);
            });

        // 3. 通过 executeJavaScript 读取渲染进程的 box 数据并保存
        //    加 2 秒超时，防止渲染进程无响应时窗口无法关闭
        const readPromise = mainWindow.webContents.executeJavaScript(
            `window.__boxDataForSave || null`
        );
        const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('executeJavaScript timeout')), 2000)
        );

        Promise.race([readPromise, timeoutPromise])
            .then(boxData => {
                if (boxData) {
                    const sessionStore = store.getStore(global.__CANBOX_ENV__.appId, 'session', path.join(global.__CANBOX_ENV__.usersPath, 'data'));
                    sessionStore.set('box', boxData);
                    console.log('[cb-jsonbox] close: box data saved');
                }
            }).catch(err => {
                console.error('[cb-jsonbox] close: save box data failed:', err.message);
            }).finally(() => {
                // 解除 close 监听，真正关闭
                mainWindow.removeAllListeners('close');
                mainWindow.close();
            });
    });
}

app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    createWindow();
    // 确保任务栏固定项与进程 AppUserModelID 关联（Windows）
    taskbar.ensure();
});

app.on('window-all-closed', () => {
    app.quit();
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
    }
});