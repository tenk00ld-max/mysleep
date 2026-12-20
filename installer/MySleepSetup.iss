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
; Apparence aux couleurs du site (Inno Setup 6.7 : thème sombre intégré, fond #0b0c18,
; images en pixels générées par images\generer.py, une par réglage d'échelle Windows).
WizardStyle=modern dark hidebevels includetitlebar
WizardBackColor=#0b0c18
WizardImageFile=images\cote-202x386.png,images\cote-269x515.png,images\cote-336x643.png,images\cote-403x772.png,images\cote-430x824.png,images\cote-498x953.png,images\cote-534x1022.png
WizardImageBackColor=#0b0c18
WizardSmallImageFile=images\lune-58.png,images\lune-77.png,images\lune-97.png,images\lune-116.png,images\lune-124.png,images\lune-143.png,images\lune-159.png
WizardSmallImageBackColor=none
UninstallDisplayIcon={app}\MySleepAgent.exe
UninstallDisplayName=MySleep

[Languages]
Name: "fr"; MessagesFile: "compiler:Languages\French.isl"

[Messages]
fr.WelcomeLabel1=Bienvenue dans MySleep
fr.WelcomeLabel2=MySleep te permet de retrouver ce PC depuis ton navigateur, où que tu sois.%n%nAucun port n'est ouvert sur ta box : ce PC se connecte lui-même au site, en connexion chiffrée. Personne ne peut le piloter sans ton compte, et tu peux couper la souris, le clavier ou expulser quelqu'un à tout moment.
fr.FinishedHeadingLabel=MySleep est installé
fr.FinishedLabel=Il reste une étape : relier ce PC à ton compte. La fenêtre MySleep va s'ouvrir avec un code à recopier sur le site.
fr.FinishedLabelNoIcons=Il reste une étape : relier ce PC à ton compte. La fenêtre MySleep va s'ouvrir avec un code à recopier sur le site.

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
; Mise à jour automatique (silencieuse) : on relance l'agent près de l'horloge.
; /RELAUNCH=user : lancée par l'agent de l'utilisateur ; /RELAUNCH=service : lancée par le service (compte SYSTEM).
Filename: "{app}\MySleepAgent.exe"; Parameters: "--startup"; Flags: nowait runasoriginaluser; Check: RelaunchFor('user')
Filename: "{app}\MySleepAgent.exe"; Parameters: "--start-tray"; Flags: runhidden nowait; Check: RelaunchFor('service')

[UninstallRun]
Filename: "{app}\MySleepAgent.exe"; Parameters: "--uninstall-service"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveService"
Filename: "{sys}\taskkill.exe"; Parameters: "/IM MySleepAgent.exe /F"; Flags: runhidden; RunOnceId: "StopAgent"

[UninstallDelete]
Type: filesandordirs; Name: "{commonappdata}\MySleep"

[Code]
// Relance de l'agent après une mise à jour silencieuse (voir [Run]).
function RelaunchFor(Mode: String): Boolean;
begin
  Result := WizardSilent and (CompareText(ExpandConstant('{param:RELAUNCH|}'), Mode) = 0);
end;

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
