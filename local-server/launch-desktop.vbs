Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "E:\源码文件夹\代充系统\desktop"
WshShell.Run """E:\源码文件夹\代充系统\desktop\node_modules\.bin\electron.cmd"" .", 0, False
