' Verification des annonces disparues, lancee par le planificateur toutes les 10 minutes.
' Fenetre totalement cachee : aucune console ne clignote, le PC reste utilisable.
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = fso.GetParentFolderName(WScript.ScriptFullName)
node = "C:\Program Files\nodejs\node.exe"
sh.Run """" & node & """ """ & sh.CurrentDirectory & "\alive-agent.mjs""", 0, False
