' Starts the Lectern server hidden (for a Windows task that runs at logon).
' Data and log: %USERPROFILE%\Lectern (state\server.log), or the folder in the LECTERN_HOME environment variable.
' The server also starts the narration worker for anything pending.
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
home = sh.ExpandEnvironmentStrings("%LECTERN_HOME%")
If home = "%LECTERN_HOME%" Then home = sh.ExpandEnvironmentStrings("%USERPROFILE%") & "\Lectern"
If Not fso.FolderExists(home) Then fso.CreateFolder(home)
If Not fso.FolderExists(home & "\state") Then fso.CreateFolder(home & "\state")
sh.Run "cmd /c cd /d """ & repo & """ && set ""LECTERN_HOME=" & home & """&& node server\server.js >> """ & home & "\state\server.log"" 2>&1", 0, False
