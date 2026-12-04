' Agent PC du bouton « Tout chercher », lance par le planificateur chaque minute.
' Fenetre totalement cachee : aucune console ne clignote, le PC reste utilisable.
' Le script node sort en moins d'une seconde s'il n'y a pas de job en attente.
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = fso.GetParentFolderName(WScript.ScriptFullName)
node = "C:\Program Files\nodejs\node.exe"
sh.Run """" & node & """ """ & sh.CurrentDirectory & "\pc-agent.mjs""", 0, False
