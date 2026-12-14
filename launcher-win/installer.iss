; Worklog for Windows: per-user install, no administrator rights.
; ISCC /DAppVersion=<version> /DSourceDir=<program folder> /DOutputDir=<dir> /DOutputBaseFilename=<name> installer.iss

#if Ver < EncodeVer(6, 3, 0)
  #error Inno Setup 6.3 or newer is required (x64compatible, UTF-8 script without BOM)
#endif
#ifndef AppVersion
  #error Pass /DAppVersion=<version>
#endif
#ifndef SourceDir
  #error Pass /DSourceDir=<program folder built by npm run program:win>
#endif
#ifndef OutputDir
  #define OutputDir "."
#endif
#ifndef OutputBaseFilename
  #define OutputBaseFilename "Worklog-setup-win-x64"
#endif

[Setup]
AppId={{4083F748-6B53-4163-8B31-CF6CA5972BEF}
AppName=Worklog
AppVersion={#AppVersion}
AppPublisher=Worklog
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=
DefaultDirName={localappdata}\Programs\Worklog
DisableDirPage=yes
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
RestartApplications=no
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\Worklog.exe
UninstallDisplayName=Worklog
ShowLanguageDialog=auto
WizardStyle=modern
Compression=lzma2
SolidCompression=yes
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBaseFilename}

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
; the content of an older version must not linger next to the new one
Type: filesandordirs; Name: "{app}\content"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Worklog"; Filename: "{app}\Worklog.exe"
Name: "{autodesktop}\Worklog"; Filename: "{app}\Worklog.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Worklog.exe"; Description: "{cm:LaunchProgram,Worklog}"; Flags: nowait postinstall skipifsilent

; Удаление убирает только папку установки: данные в %LOCALAPPDATA%\Worklog остаются,
; как и копии worklog.exe и worklog-secrets.exe в %LOCALAPPDATA%\Worklog\bin.
