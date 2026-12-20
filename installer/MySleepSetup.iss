; Installateur MySleep (Inno Setup 6), compilé automatiquement par GitHub Actions.
;   iscc /DAppVersion=0.3.0 /DSourceExe=..\publish\MySleepAgent.exe installer\MySleepSetup.iss
;
; Ce qu'il fait :
;   - copie MySleepAgent.exe dans « Program Files\MySleep » ;
;   - option (cochée) : installe le service MySleep, qui permet de voir et piloter
;     l'écran de connexion, les fenêtres UAC, et d'envoyer Ctrl+Alt+Suppr ;
;   - lance l'agent pour relier le PC. Aucun port n'est ouvert sur la box :
;     l'agent et le service se connectent eux-mêmes au site (connexion sortante chiffrée).

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceExe
  #define SourceExe "..\publish\MySleepAgent.exe"
#endif

[Setup]
AppId={{6E2F7A4B-8C1D-4F3E-9A5B-2D7C9E1F0A34}
AppName=MySleep
AppVersion={#AppVersion}
AppPublisher=MySleep
AppPublisherURL=https://github.com/tenk00ld-max/mysleep
DefaultDirName={autopf}\MySleep
DefaultGroupName=MySleep
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir=..\publish
OutputBaseFilename=MySleepSetup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\MySleepAgent.exe
UninstallDisplayName=MySleep

[Languages]
Name: "fr"; MessagesFile: "compiler:Languages\French.isl"

[Tasks]
Name: "service"; Description: "Écran de connexion, fenêtres UAC et Ctrl+Alt+Suppr (service Windows MySleep)"; GroupDescription: "Options :"
Name: "desktopicon"; Description: "Raccourci sur le Bureau"; GroupDescription: "Options :"; Flags: unchecked

[Files]
Source: "{#SourceExe}"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\MySleep"; Filename: "{app}\MySleepAgent.exe"
Name: "{autodesktop}\MySleep"; Filename: "{app}\MySleepAgent.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\MySleepAgent.exe"; Parameters: "--install-service"; StatusMsg: "Installation du service MySleep…"; Flags: runhidden waituntilterminated; Tasks: service
Filename: "{app}\MySleepAgent.exe"; Description: "Lancer MySleep et relier ce PC"; Flags: postinstall nowait skipifsilent runasoriginaluser

[UninstallRun]
Filename: "{app}\MySleepAgent.exe"; Parameters: "--uninstall-service"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveService"
Filename: "{sys}\taskkill.exe"; Parameters: "/IM MySleepAgent.exe /F"; Flags: runhidden; RunOnceId: "StopAgent"

[UninstallDelete]
Type: filesandordirs; Name: "{commonappdata}\MySleep"

[Code]
// Avant de remplacer le programme : on arrête le service et l'agent qui l'utilisent.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  Exec(ExpandConstant('{sys}\sc.exe'), 'stop MySleepAgent', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM MySleepAgent.exe /F', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Sleep(1500);
  Result := '';
end;

// Mise à jour sans l'option service : on retire un éventuel ancien service.
procedure CurStepChanged(CurStep: TSetupStep);
var
  Code: Integer;
begin
  if (CurStep = ssPostInstall) and not WizardIsTaskSelected('service') then
    Exec(ExpandConstant('{app}\MySleepAgent.exe'), '--uninstall-service', '', SW_HIDE, ewWaitUntilTerminated, Code);
end;
