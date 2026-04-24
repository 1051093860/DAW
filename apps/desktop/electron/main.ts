import { app, BrowserWindow, Menu, ipcMain, dialog } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs/promises'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

let mainWindow: BrowserWindow | null = null
const auxiliaryWindows = new Map<string, BrowserWindow>()

type AuxiliaryWindowMode = 'piano-roll' | 'fragment-entry' | 'instrument'

app.whenReady().then(() => {
  setupIpcHandlers()

  mainWindow = createBrowserWindow({ width: 1440, height: 900, minWidth: 900, minHeight: 600 })

  loadWindow(mainWindow, 'main')
  buildMenu()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    mainWindow = createBrowserWindow({ width: 1440, height: 900, minWidth: 900, minHeight: 600 })
    loadWindow(mainWindow, 'main')
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

function createBrowserWindow(bounds: {
  width: number
  height: number
  minWidth?: number
  minHeight?: number
  parent?: BrowserWindow
}) {
  return new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    minWidth: bounds.minWidth,
    minHeight: bounds.minHeight,
    parent: bounds.parent,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#1a1a1a',
      symbolColor: '#aaaaaa',
      height: 28,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
}

function loadWindow(browserWindow: BrowserWindow, mode: 'main' | 'piano-roll' | 'fragment-entry' | 'instrument', refId?: string) {
  const devServerUrl = process.env.VITE_DEV_SERVER_URL
  let search = '?window=main'

  if (mode === 'piano-roll' && refId) {
    search = `?window=piano-roll&patternId=${encodeURIComponent(refId)}`
  }

  if (mode === 'fragment-entry' && refId) {
    search = `?window=fragment-entry&entryId=${encodeURIComponent(refId)}`
  }

  if (mode === 'instrument' && refId) {
    search = `?window=instrument&instrumentId=${encodeURIComponent(refId)}`
  }

  if (devServerUrl) {
    void browserWindow.loadURL(`${devServerUrl}${search}`)
  } else {
    void browserWindow.loadFile(path.join(__dirname, '../dist/index.html'), {
      search,
    })
  }
}

function getAuxiliaryWindowBounds(mode: AuxiliaryWindowMode) {
  if (mode === 'instrument') {
    return { width: 960, height: 760, minWidth: 720, minHeight: 560 }
  }

  if (mode === 'piano-roll') {
    return { width: 1100, height: 720, minWidth: 900, minHeight: 520 }
  }

  return { width: 980, height: 720, minWidth: 760, minHeight: 520 }
}

function openAuxiliaryWindow(mode: AuxiliaryWindowMode, refId: string, senderWindow: BrowserWindow | null) {
  const windowKey = `${mode}:${refId}`
  const existingWindow = auxiliaryWindows.get(windowKey)
  if (existingWindow && !existingWindow.isDestroyed()) {
    if (existingWindow.isMinimized()) {
      existingWindow.restore()
    }
    existingWindow.focus()
    return true
  }

  const browserWindow = createBrowserWindow({
    ...getAuxiliaryWindowBounds(mode),
    parent: senderWindow ?? mainWindow ?? undefined,
  })

  auxiliaryWindows.set(windowKey, browserWindow)
  browserWindow.on('closed', () => {
    const currentWindow = auxiliaryWindows.get(windowKey)
    if (currentWindow === browserWindow) {
      auxiliaryWindows.delete(windowKey)
    }
  })

  loadWindow(browserWindow, mode, refId)
  return true
}

function buildMenu() {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        {
          label: 'New Project',
          accelerator: 'CmdOrCtrl+N',
          click: () => ipcSend('file:new'),
        },
        {
          label: 'Open...',
          accelerator: 'CmdOrCtrl+O',
          click: () => ipcSend('file:open'),
        },
        {
          label: 'Save',
          accelerator: 'CmdOrCtrl+S',
          click: () => ipcSend('file:save'),
        },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        {
          label: 'Undo',
          accelerator: 'CmdOrCtrl+Z',
          click: () => ipcSend('edit:undo'),
        },
        {
          label: 'Redo',
          accelerator: 'CmdOrCtrl+Y',
          click: () => ipcSend('edit:redo'),
        },
      ],
    },
    {
      label: 'Transport',
      submenu: [
        {
          label: 'Play/Stop',
          accelerator: 'Space',
          click: () => ipcSend('transport:toggle'),
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Toggle DevTools',
          accelerator: 'F12',
          click: () => {
            const focusedWindow = BrowserWindow.getFocusedWindow()
            focusedWindow?.webContents.toggleDevTools()
          },
        },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function ipcSend(channel: string) {
  mainWindow?.webContents.send(channel)
}

function setupIpcHandlers() {
  ipcMain.handle('window:open', (event, mode: AuxiliaryWindowMode, refId: string) => {
    if (!refId) {
      return false
    }

    const senderWindow = BrowserWindow.fromWebContents(event.sender)
    return openAuxiliaryWindow(mode, refId, senderWindow)
  })

  ipcMain.handle('project:save', async (_event: unknown, data: string) => {
    const result = await dialog.showSaveDialog(mainWindow!, {
      title: 'Save Project',
      defaultPath: 'untitled.daw',
      filters: [{ name: 'DAW Project', extensions: ['daw'] }],
    })
    if (result.canceled || !result.filePath) return false
    await fs.writeFile(result.filePath, data, 'utf-8')
    return true
  })

  ipcMain.handle('project:open', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: 'Open Project',
      filters: [{ name: 'DAW Project', extensions: ['daw'] }],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const content = await fs.readFile(result.filePaths[0], 'utf-8')
    return content
  })

  ipcMain.handle('vst:select-file', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: 'Import Plugin',
      filters: [{ name: 'Plugin Files', extensions: ['vst3', 'dll'] }],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle('sf2:select-file', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: 'Import SoundFont',
      filters: [{ name: 'SoundFont 2', extensions: ['sf2'] }],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })
}
