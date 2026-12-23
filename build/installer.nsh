; Até a 0.8.1 o desinstalador saía com defeito e não abria, o que travava a atualização.
; Nessas versões, pula a desinstalação e instala por cima.
!include "WordFunc.nsh"

!macro customInit
  ReadRegStr $R8 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
  ${if} $R8 != ""
    ${VersionCompare} "$R8" "0.8.1" $R9
    ${if} $R9 != 1
      DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
      DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" QuietUninstallString
    ${endif}
  ${endif}
!macroend
