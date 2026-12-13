using UnrealBuildTool;

public class ArmbarWebEditorTarget : TargetRules
{
    public ArmbarWebEditorTarget(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Editor;
        DefaultBuildSettings = BuildSettingsVersion.Latest;
        IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
        ExtraModuleNames.Add("ArmbarWeb");
    }
}
