import { contextBridge } from "electron";

contextBridge.exposeInMainWorld("hoomanDesktop", {
  isDesktopApp: true,
  platform: process.platform,
});
