#include "ArmbarStage.h"

#if WITH_EDITOR
#include "Engine/GameViewportClient.h"
#include "Engine/World.h"
#include "GameFramework/PlayerController.h"
#include "HAL/FileManager.h"
#include "Misc/Paths.h"
#include "Serialization/Archive.h"
#include "ShaderCompiler.h"
#include "UnrealClient.h"

// Offline films use the same stage, poses, colours and floor as the web build.
// Read one complete viewport per source sample, independent of machine speed.
void AArmbarStage::CaptureStudies()
{
    auto* View = GetWorld()->GetGameViewport();
    auto* Player = Cast<APlayerController>(GetController());
    if (!View || !View->Viewport || !Player || !Player->GetHUD()) return;
    Player->GetHUD()->bShowHUD = false;
    static const FString Base = FPaths::ProjectContentDir() / TEXT("Playback");
    static const FString Dest = FPaths::ProjectDir() / TEXT("Local/Films");
    static TArray<FString> Files;
    static int32 Take = 0;
    static int32 Sample = -30;
    static bool Pending = false;
    static TUniquePtr<FArchive> Stream;
    static FString Output;
    static FDelegateHandle Callback;

    if (!Callback.IsValid())
    {
        IFileManager::Get().MakeDirectory(*Dest, true);
        IFileManager::Get().FindFiles(Files, *(Base / TEXT("*.take")), true, false);
        Files.Sort();
        Callback = View->OnEndDraw().AddWeakLambda(this, [View]()
        {
            if (!Pending) return;
            Pending = false;
            if (Sample >= 0)
            {
                TArray<FColor> Colors;
                if (!View->Viewport->ReadPixels(Colors) || Colors.Num() != 1280 * 720)
                {
                    UE_LOG(LogTemp, Fatal, TEXT("Could not read 1280x720 frame for %s"), *Output);
                }
                Stream->Serialize(Colors.GetData(), Colors.Num() * 4);
                if (Stream->IsError()) UE_LOG(LogTemp, Fatal, TEXT("Cannot write frame for %s"), *Output);
            }
            ++Sample;
        });
    }
    if (Pending || (GShaderCompilingManager && GShaderCompilingManager->IsCompiling())) return;
    if (Stream && Sample == Clip.NumFrames)
    {
        if (!Stream->Close()) UE_LOG(LogTemp, Fatal, TEXT("Cannot finish %s"), *Output);
        Stream.Reset();
        UE_LOG(LogTemp, Display, TEXT("JQ complete %s: %d"), *Output, Sample);
        ++Take;
        Sample = -4;
    }
    while (!Stream)
    {
        if (Take >= Files.Num() * 2)
        {
            View->OnEndDraw().Remove(Callback);
            FPlatformMisc::RequestExit(false);
            return;
        }
        const FString& Name = Files[Take / 2];
        const bool bBlue = (Take % 2) != 0;
        Output = Dest / (FPaths::GetBaseFilename(Name) + (bBlue ? TEXT("-opponent.bgra") : TEXT("-fighter.bgra")));
        Clip = FArmbarClip();
        if (!Clip.Load(Base / Name, bBlue))
        {
            UE_LOG(LogTemp, Fatal, TEXT("Invalid study %s"), *Name);
        }
        const int64 ExistingSize = IFileManager::Get().FileSize(*Output);
        if (ExistingSize == int64(1280) * 720 * 4 * Clip.NumFrames)
        {
            ++Take;
            continue;
        }
        if (ExistingSize >= 0)
        {
            UE_LOG(LogTemp, Error, TEXT("Preserving incomplete capture %s. Move it before retrying."), *Output);
            View->OnEndDraw().Remove(Callback);
            FPlatformMisc::RequestExitWithStatus(false, 1);
            return;
        }
        Stream.Reset(IFileManager::Get().CreateFileWriter(*Output, FILEWRITE_NoReplaceExisting));
        if (!Stream) UE_LOG(LogTemp, Fatal, TEXT("Cannot record %s"), *Output);
        ViewYaw = Clip.Yaw;
        ViewPitch = Clip.Pitch;
        Zoom = .92f;
        UE_LOG(LogTemp, Display, TEXT("JQ recording %s"), *Output);
    }
    Frame = float(FMath::Max(0, Sample));
    Clip.Pose(*Athletes, int32(Frame));
    UpdateCamera(1280, 720);
    Pending = true;
}
#endif
