Set fso = CreateObject("Scripting.FileSystemObject")
rootDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
desktopDir = rootDir & "\desktop"
electronExe = desktopDir & "\node_modules\electron\dist\electron.exe"
Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = desktopDir
WshShell.Run """" & electronExe & """ """ & desktopDir & """", 1, False
