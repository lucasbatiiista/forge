; The installer of Forge for Windows. It only asks and unpacks: `forge-core setup` does the rest, as in every system.
; Built by scripts/build.ts --installer, which gives VERSION, FROM (the programs), TO and ICON.
Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "Sections.nsh"

Name "Forge"
OutFile "${TO}"
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /SOLID lzma
BrandingText "Forge ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Forge"
VIAddVersionKey "FileDescription" "Forge"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" ""

!define MUI_ICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_COMPONENTSPAGE_SMALLDESC
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE AtLeastOne
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION OpenApp
!define MUI_PAGE_CUSTOMFUNCTION_SHOW HideOpen
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "PortugueseBR"

LangString ENGINE ${LANG_ENGLISH} "Engine (always)"
LangString ENGINE ${LANG_PORTUGUESEBR} "Motor (sempre)"
LangString ENGINE_IS ${LANG_ENGLISH} "forge-core: what does the work, for the app, the terminal and the agents."
LangString ENGINE_IS ${LANG_PORTUGUESEBR} "forge-core: quem faz o trabalho, para o app, o terminal e os agentes."
LangString APP ${LANG_ENGLISH} "App"
LangString APP ${LANG_PORTUGUESEBR} "App"
LangString APP_IS ${LANG_ENGLISH} "The window with everything, and its shortcut."
LangString APP_IS ${LANG_PORTUGUESEBR} "A janela com tudo, e o atalho dela."
LangString TERM ${LANG_ENGLISH} "Terminal"
LangString TERM ${LANG_PORTUGUESEBR} "Terminal"
LangString TERM_IS ${LANG_ENGLISH} "The forge command and its screen."
LangString TERM_IS ${LANG_PORTUGUESEBR} "O comando forge e a tela dele."
LangString AGENTS ${LANG_ENGLISH} "Agents"
LangString AGENTS ${LANG_PORTUGUESEBR} "Agentes"
LangString AGENTS_IS ${LANG_ENGLISH} "Registers Forge's tools in the agent. Only what is installed is changed."
LangString AGENTS_IS ${LANG_PORTUGUESEBR} "Registra as ferramentas do Forge no agente. Só muda o que estiver instalado."
LangString ALONE ${LANG_ENGLISH} "With neither the app, nor the terminal, nor an agent, there is no way to open Forge. Install only the engine?"
LangString ALONE ${LANG_PORTUGUESEBR} "Sem o app, sem o terminal e sem um agente, não há como abrir o Forge. Instalar só o motor?"
LangString FAILED ${LANG_ENGLISH} "Forge could not be installed. The details say why."
LangString FAILED ${LANG_PORTUGUESEBR} "Não foi possível instalar o Forge. Os detalhes dizem por quê."

Var Args
Var Agents

Section "$(ENGINE)" SecEngine
  SectionIn RO
  SetOutPath "$PLUGINSDIR\forge"
  File "${FROM}\forge-core.exe"
  File "${FROM}\forge.exe"
  File "${FROM}\forge-app.exe"
SectionEnd
Section "$(APP)" SecApp
SectionEnd
Section "$(TERM)" SecTerm
SectionEnd
SectionGroup /e "$(AGENTS)" SecAgents
  Section "Claude Code" SecClaude
  SectionEnd
  Section "Codex" SecCodex
  SectionEnd
  Section "Gemini CLI" SecGemini
  SectionEnd
  Section "OpenCode" SecOpenCode
  SectionEnd
  Section "Antigravity" SecAgy
  SectionEnd
SectionGroupEnd

!macro Agent section id
  ${If} ${SectionIsSelected} ${section}
    StrCpy $Agents "$Agents${id},"
  ${EndIf}
!macroend
Function Choices
  StrCpy $Args ""
  StrCpy $Agents ""
  ${If} ${SectionIsSelected} ${SecApp}
    StrCpy $Args "--app"
  ${Else}
    StrCpy $Args "--no-app"
  ${EndIf}
  ${If} ${SectionIsSelected} ${SecTerm}
    StrCpy $Args "$Args --terminal"
  ${Else}
    StrCpy $Args "$Args --no-terminal"
  ${EndIf}
  !insertmacro Agent ${SecClaude} "claude-code"
  !insertmacro Agent ${SecCodex} "codex"
  !insertmacro Agent ${SecGemini} "gemini"
  !insertmacro Agent ${SecOpenCode} "opencode"
  !insertmacro Agent ${SecAgy} "antigravity"
FunctionEnd

Function AtLeastOne
  Call Choices
  ${If} $Agents == ""
  ${AndIfNot} ${SectionIsSelected} ${SecApp}
  ${AndIfNot} ${SectionIsSelected} ${SecTerm}
    MessageBox MB_YESNO|MB_ICONEXCLAMATION "$(ALONE)" IDYES +2
    Abort
  ${EndIf}
FunctionEnd

Section -Setup
  Call Choices
  nsExec::ExecToLog '"$PLUGINSDIR\forge\forge-core.exe" setup $Args "--agents=$Agents" --from "$PLUGINSDIR\forge"'
  Pop $0
  ${If} $0 != 0
    SetDetailsView show
    MessageBox MB_ICONSTOP "$(FAILED)"
    Abort
  ${EndIf}
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecEngine} "$(ENGINE_IS)"
  !insertmacro MUI_DESCRIPTION_TEXT ${SecApp} "$(APP_IS)"
  !insertmacro MUI_DESCRIPTION_TEXT ${SecTerm} "$(TERM_IS)"
  !insertmacro MUI_DESCRIPTION_TEXT ${SecClaude} "$(AGENTS_IS)"
  !insertmacro MUI_DESCRIPTION_TEXT ${SecCodex} "$(AGENTS_IS)"
  !insertmacro MUI_DESCRIPTION_TEXT ${SecGemini} "$(AGENTS_IS)"
  !insertmacro MUI_DESCRIPTION_TEXT ${SecOpenCode} "$(AGENTS_IS)"
  !insertmacro MUI_DESCRIPTION_TEXT ${SecAgy} "$(AGENTS_IS)"
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Function .onInit
  InitPluginsDir
FunctionEnd
Function HideOpen
  ${IfNot} ${SectionIsSelected} ${SecApp}
    SendMessage $mui.FinishPage.Run ${BM_SETCHECK} ${BST_UNCHECKED} 0
    ShowWindow $mui.FinishPage.Run ${SW_HIDE}
  ${EndIf}
FunctionEnd
Function OpenApp
  Exec '"$LOCALAPPDATA\Programs\Forge\forge-app.exe"'
FunctionEnd
