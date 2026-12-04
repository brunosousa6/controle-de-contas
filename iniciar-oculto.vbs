Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName) & "\app"
sh.Environment("Process")("PORT") = "3000"
sh.Run "cmd /c """"C:\Program Files\nodejs\node.exe"" server.js >> servidor.log 2>&1""", 0, False
