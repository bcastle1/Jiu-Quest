using UnrealBuildTool;

public class ArmbarWebTarget : TargetRules
{
    public ArmbarWebTarget(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Game;
        DefaultBuildSettings = BuildSettingsVersion.Latest;
        IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
        ExtraModuleNames.Add("ArmbarWeb");
    }
}
