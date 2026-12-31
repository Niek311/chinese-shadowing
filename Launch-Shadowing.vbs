Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
projDir = fso.GetParentFolderName(WScript.ScriptFullName)

' Check if server is already listening on port 8765
checkCmd = "powershell -NoProfile -WindowStyle Hidden -Command ""if (Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"""
isRunning = WshShell.Run(checkCmd, 0, True)

If isRunning <> 0 Then
  serverCmd = """" & projDir & "\.venv\Scripts\pythonw.exe"" -m uvicorn backend.main:app --host 127.0.0.1 --port 8765"
  WshShell.CurrentDirectory = projDir
  WshShell.Run serverCmd, 0, False
  WScript.Sleep 2200
End If

WshShell.Run "http://127.0.0.1:8765", 1, False
