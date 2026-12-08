# Brightness in a Windows VM

A Windows VM with a passed-through GPU (the RTX) drives the monitor itself, so it can set the
brightness itself over DDC/CI, through the GPU's own cable. Nothing on the host is needed.

[Twinkle Tray](https://twinkletray.com) makes it comfortable: a brightness slider in the tray that
looks like Windows 11's own, hotkeys, and the scroll wheel over the tray icon.

```powershell
powershell -ExecutionPolicy Bypass -File install-brightness.ps1
```

Run it as the user who sits at the VM, once per VM. Then, in Twinkle Tray's Settings → Hotkeys,
pick keys for brightness up and down (Ctrl+Alt+↑/↓, or the brightness keys of your keyboard).

The value lives in the monitor: the menu's Brightness widget and the slider in a Linux VM show
what Windows set, and the other way round.

If the slider stays grey, the monitor has DDC/CI switched off in its own menu (Dell: Menu → Others
→ DDC/CI → On), or the VM's GPU driver hides it: then a VM without a GPU of its own (VirGL) can
still use the GNOME extension next door, which goes through the host.
