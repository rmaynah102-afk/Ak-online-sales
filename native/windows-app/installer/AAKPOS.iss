#define AppName "AAK POS"
#define AppVersion "2.1.317"
#define AppExe "AKSale.Native.Windows.exe"

[Setup]
AppId={{8A44D65C-4C31-4B0D-9A82-2B62A6D9D8A1}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=AAK POS
DefaultDirName={localappdata}\Programs\AAK POS
DefaultGroupName=AAK POS
OutputDir=..\publish
OutputBaseFilename=AAK-POS-Windows-Setup
PrivilegesRequired=lowest
ArchitecturesInstallIn64BitMode=x64
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=AAK POS

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional icons:"

[Files]
Source: "..\publish\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\AAK POS"; Filename: "{app}\{#AppExe}"
Name: "{autodesktop}\AAK POS"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "Launch AAK POS"; Flags: postinstall nowait skipifsilent
