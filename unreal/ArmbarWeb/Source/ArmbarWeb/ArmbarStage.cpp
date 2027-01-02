#include "ArmbarStage.h"
#include "ArmbarLayout.h"
#include "Camera/CameraComponent.h"
#include "Components/DirectionalLightComponent.h"
#include "Components/PointLightComponent.h"
#include "Components/SceneComponent.h"
#include "Engine/EngineBaseTypes.h"
#include "Engine/Scene.h"
#include "GameFramework/PlayerController.h"
#include "InputCoreTypes.h"
#include "Materials/MaterialInterface.h"
#include "Misc/Paths.h"
#include "Misc/CommandLine.h"
#include "Misc/Parse.h"
#include "UObject/ConstructorHelpers.h"

AArmbarGameMode::AArmbarGameMode()
{
    DefaultPawnClass = AArmbarStage::StaticClass();
    HUDClass = AArmbarHUD::StaticClass();
}

AArmbarStage::AArmbarStage()
{
    PrimaryActorTick.bCanEverTick = true;
    SetRootComponent(CreateDefaultSubobject<USceneComponent>(TEXT("Origin")));

    Camera = CreateDefaultSubobject<UCameraComponent>(TEXT("Orbit"));
    Camera->SetupAttachment(RootComponent);
    Camera->SetConstraintAspectRatio(false);
    auto& Post = Camera->PostProcessSettings;
    Post.bOverride_AutoExposureMethod = true;
    Post.AutoExposureMethod = AEM_Manual;
    Post.bOverride_AutoExposureApplyPhysicalCameraExposure = true;
    Post.AutoExposureApplyPhysicalCameraExposure = false;
    Post.bOverride_AutoExposureBias = true;
    Post.AutoExposureBias = 0.f;

    static ConstructorHelpers::FObjectFinder<UMaterialInterface> ColorMaterial(
        TEXT("/Engine/EngineDebugMaterials/VertexColorMaterial.VertexColorMaterial"));
    Mat = CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("Tatami"));
    Athletes = CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("Athletes"));
    for (UProceduralMeshComponent* Component : { Mat.Get(), Athletes.Get() })
    {
        Component->SetupAttachment(RootComponent);
        Component->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        Component->SetCanEverAffectNavigation(false);
        if (ColorMaterial.Succeeded()) Component->SetMaterial(0, ColorMaterial.Object);
    }
    Mat->SetCastShadow(false);
    Athletes->SetCastShadow(true);

    auto* Key = CreateDefaultSubobject<UDirectionalLightComponent>(TEXT("Key"));
    Key->SetupAttachment(RootComponent);
    Key->SetMobility(EComponentMobility::Movable);
    Key->SetRelativeRotation(FRotator(-54, -134, 0));
    Key->SetIntensity(3.2f);
    Key->SetLightColor(FLinearColor(1.f, .93f, .87f));
    Key->SetSpecularScale(.38f);
    Key->SetCastShadows(true);
    Key->SetDynamicShadowDistanceMovableLight(1050.f);
    Key->SetDynamicShadowCascades(2);
    Key->SetShadowBias(.3f);

    // Only one directional light is guaranteed on mobile. Local fill keeps
    // faces readable when the camera rotates to the shadow side.
    auto AddFill = [this](FName Name, FVector Position, float Candelas, FLinearColor Color)
    {
        auto* Light = CreateDefaultSubobject<UPointLightComponent>(Name);
        Light->SetupAttachment(RootComponent);
        Light->SetMobility(EComponentMobility::Movable);
        Light->SetRelativeLocation(Position);
        Light->SetCastShadows(false);
        Light->SetIntensityUnits(ELightUnits::Candelas);
        Light->SetIntensity(Candelas);
        Light->SetLightColor(Color);
        Light->SetSpecularScale(.25f);
        Light->SetAttenuationRadius(700.f);
    };
    AddFill(TEXT("Rim"), FVector(-220, 35, 175), 19.f, FLinearColor(.69f, .83f, 1.f));
    AddFill(TEXT("Fill"), FVector(68, -228, 125), 12.f, FLinearColor(.84f, .90f, 1.f));
}

void AArmbarStage::BuildFloor()
{
    TArray<FVector> Points, Normals;
    TArray<int32> Indices;
    TArray<FColor> Colors;
    auto Quad = [&](float X, float Y, float W, float H, float Z, FColor RGB)
    {
        const int32 I = Points.Num();
        Points.Emplace(X, Y, Z);
        Points.Emplace(X, Y + H, Z);
        Points.Emplace(X + W, Y + H, Z);
        Points.Emplace(X + W, Y, Z);
        for (int32 K = 0; K < 4; ++K)
        {
            Normals.Add(FVector::UpVector);
            Colors.Add(FLinearColor::FromSRGBColor(RGB).ToFColor(false));
        }
        Indices.Append({I, I+1, I+2, I, I+2, I+3});
    };
    // Keep the floor still. The lowest parts of the cloth compress into it.
    Quad(-3200, -3200, 6400, 6400, -3.5f, FColor(29, 41, 52));
    for (int32 X = -5; X <= 5; ++X)
    {
        for (int32 Y = -5; Y <= 5; ++Y)
        {
            const bool bInside = FMath::Max(FMath::Abs(X), FMath::Abs(Y)) <= 2;
            const FColor Slate = (X + Y) % 2 == 0 ? FColor(68, 87, 102) : FColor(65, 83, 98);
            Quad(X*100.f-50.f, Y*100.f-50.f, 99.6f, 99.6f, -3.f, bInside ? Slate : FColor(42, 56, 71));
        }
    }
    Mat->CreateMeshSection(0, Points, Indices, Normals, {}, Colors, {}, false);
}

void AArmbarStage::BeginPlay()
{
    Super::BeginPlay();
    bLobby = FParse::Param(FCommandLine::Get(), TEXT("JQLobby"));
    if (bLobby) return;
    if (!Athletes->GetMaterial(0))
    {
        Failure = TEXT("The vertex color material was missing from the build.");
        return;
    }
    FString Take;
    const bool bStudy = FParse::Value(FCommandLine::Get(), TEXT("-JQTake="), Take);
    if (bStudy)
    {
        if (Take.IsEmpty() || Take.Len() > 64) { Failure = TEXT("Invalid take."); return; }
        for (const TCHAR C : Take)
            if (!FChar::IsAlnum(C) && C != '-') { Failure = TEXT("Invalid take."); return; }
    }
    const FString Name = bStudy ? Take + TEXT(".take") : FString(TEXT("straight-armlock-mount.take"));
    if (!Clip.Load(FPaths::ProjectContentDir() / TEXT("Playback") / Name,
                   FParse::Param(FCommandLine::Get(), TEXT("JQBlue"))))
    {
        Failure = TEXT("This technique could not be loaded.");
        return;
    }
    ViewYaw = Clip.Yaw;
    ViewPitch = Clip.Pitch;
    BuildFloor();
    Clip.Pose(*Athletes, 0);
    UpdateCamera(1280, 720);
}

void AArmbarStage::UpdateCamera(int32 Width, int32 Height)
{
    if (Width < 1 || Height < 1) return;
    const float Aspect = float(Width) / Height;
    const float HalfAngle = FMath::Tan(FMath::DegreesToRadians(18.5f));
    Camera->SetFieldOfView(2.f * FMath::RadiansToDegrees(FMath::Atan(HalfAngle * FMath::Max(Aspect, 1.f))));
    const float ShortDisplay = FMath::Clamp(490.f / Height, 1.f, 1.45f);
    double Radius;
    FVector Aim;
    if (!Clip.Framing.IsEmpty())
    {
        const int32 I = FMath::Min(FMath::FloorToInt(Frame), Clip.NumFrames - 1);
        const auto& A = Clip.Framing[I];
        const auto& B = Clip.Framing[FMath::Min(I + 1, Clip.NumFrames - 1)];
        const FVector4f Key = A + (B - A) * (Frame - I);
#if WITH_EDITOR
        // The film capture has no HUD. Keep its registered camera and masks.
        Radius = Key.W * FMath::Clamp(1.f + (.78f - Aspect) * .44f, 1.f, 1.22f);
#else
        // The 37 degree field of view follows the shorter screen dimension.
        // At Fit view the widest takedown needs 1.22 radii on either side.
        // Leave room for both feet and for the timeline below the lower gi.
        const float Across = 1.35f / FMath::Max(Aspect, 1.f);
        const float Vertical = 1.10f * FMath::Min(Aspect, 1.f);
        Radius = Key.W * FMath::Max(Across, Vertical);
#endif
        Aim = FVector(Key.X, Key.Y, Key.Z);
    }
    else
    {
        const FVector Span = Clip.StageBounds.GetSize();
        Radius = FMath::Max(Span.X, Span.Y) * .594;
        Aim = Clip.StageBounds.GetCenter() + FVector(-4, 12, 0);
        Aim.Z = 21;
    }
    const FVector Direction = FRotator(ViewPitch, ViewYaw, 0).Vector();
    Camera->SetRelativeLocationAndRotation(Aim + Direction * (Zoom * ShortDisplay * Radius / HalfAngle),
        (-Direction).Rotation());
}

void AArmbarStage::TogglePlayback()
{
    if (Frame >= Clip.NumFrames) Frame = 0;
    bPlaying = !bPlaying;
}

void AArmbarStage::ReadControls(APlayerController& Player, int32 Width, int32 Height, float DeltaSeconds)
{
    auto Action = [this](int32 Button)
    {
        switch (Button)
        {
        case 0: TogglePlayback(); break;
        case 1: Frame = 0; bPlaying = true; break;
        case 2: Rate = Rate == .25f ? 1.f : Rate * .5f; break;
        case 3: ViewYaw = Clip.Yaw; ViewPitch = Clip.Pitch; Zoom = 1.f; break;
        }
    };
    if (Player.WasInputKeyJustPressed(EKeys::SpaceBar)) Action(0);
    if (Player.WasInputKeyJustPressed(EKeys::R)) Action(1);
    if (Player.WasInputKeyJustPressed(EKeys::S)) Action(2);
    if (Player.WasInputKeyJustPressed(EKeys::F)) Action(3);
    if (Player.WasInputKeyJustPressed(EKeys::MouseScrollUp)) Zoom *= .90f;
    if (Player.WasInputKeyJustPressed(EKeys::MouseScrollDown)) Zoom /= .90f;
    const int32 Step = int32(Player.WasInputKeyJustPressed(EKeys::Right)) -
        int32(Player.WasInputKeyJustPressed(EKeys::Left));
    if (Step != 0)
    {
        bPlaying = false;
        Frame = FMath::Clamp(FMath::Min(FMath::FloorToInt(Frame), Clip.NumFrames - 1) + Step, 0, Clip.NumFrames - 1);
    }
    ViewYaw += 80.f * DeltaSeconds * (int32(Player.IsInputKeyDown(EKeys::D)) - int32(Player.IsInputKeyDown(EKeys::A)));
    ViewPitch += 60.f * DeltaSeconds * (int32(Player.IsInputKeyDown(EKeys::Up)) - int32(Player.IsInputKeyDown(EKeys::Down)));

    const FArmbarLayout Layout(Width, Height);
    float X = 0, Y = 0, X2 = 0, Y2 = 0;
    bool bTouch = false, bSecond = false;
    Player.GetInputTouchState(ETouchIndex::Touch1, X, Y, bTouch);
    Player.GetInputTouchState(ETouchIndex::Touch2, X2, Y2, bSecond);
    const bool bDown = bTouch || (Player.GetMousePosition(X, Y) &&
        (Player.IsInputKeyDown(EKeys::LeftMouseButton) || Player.WasInputKeyJustPressed(EKeys::LeftMouseButton)));
    const FVector2D Here(X, Y);
    if (!bDown)
    {
        Drag = EDrag::None;
    }
    else if (bTouch && bSecond)
    {
        const float Pinch = FMath::Max(1.f, float((Here - FVector2D(X2, Y2)).Size()));
        if (PreviousPinch > 0.f) Zoom *= PreviousPinch / Pinch;
        PreviousPinch = Pinch;
        Drag = EDrag::Orbit;
    }
    else
    {
        if (Drag == EDrag::None)
        {
            if (Y >= Layout.ButtonY)
            {
                Drag = EDrag::Button;
                Action(FMath::FloorToInt((X - Layout.Margin) / Layout.Pitch));
            }
            else if (Y >= Layout.TimelineY - Layout.Margin)
            {
                Drag = EDrag::Scrub;
                bPlaying = false;
            }
            else
            {
                Drag = EDrag::Orbit;
            }
        }
        else if (Drag == EDrag::Orbit && PreviousPinch == 0.f)
        {
            ViewYaw -= float(Here.X - Pointer.X) * 350.f / Width;
            ViewPitch += float(Here.Y - Pointer.Y) * 140.f / Height;
        }
        if (Drag == EDrag::Scrub)
        {
            Frame = (Clip.NumFrames - 1) * FMath::Clamp((X - Layout.Margin) / (Width - 2.f * Layout.Margin), 0.f, 1.f);
        }
    }
    if (!bTouch || !bSecond) PreviousPinch = 0;
    Pointer = Here;
    Zoom = FMath::Clamp(Zoom, .36f, 2.f);
    ViewPitch = FMath::Clamp(ViewPitch, 11.f, 87.f);
}

void AArmbarStage::Tick(float DeltaSeconds)
{
    Super::Tick(DeltaSeconds);
    if (bLobby)
    {
        TickLobby();
        return;
    }
    if (!Failure.IsEmpty() || !Clip.NumFrames) return;
#if WITH_EDITOR
    static const bool bCapture = FParse::Param(FCommandLine::Get(), TEXT("JQCapture"));
    if (bCapture)
    {
        CaptureStudies();
        return;
    }
#endif
    if (auto* Player = Cast<APlayerController>(GetController()))
    {
        // A pawn can be possessed after BeginPlay on the Entry map.
        if (!bInputReady)
        {
            FInputModeGameAndUI Mode;
            Mode.SetHideCursorDuringCapture(false).SetLockMouseToViewportBehavior(EMouseLockMode::DoNotLock);
            Player->SetInputMode(Mode);
            Player->SetShowMouseCursor(true);
            bInputReady = true;
        }
        int32 Width = 0, Height = 0;
        Player->GetViewportSize(Width, Height);
        if (Width < 1 || Height < 1) return;
        ReadControls(*Player, Width, Height, DeltaSeconds);
        UpdateCamera(Width, Height);
    }
    if (bPlaying)
    {
        Frame += DeltaSeconds * Clip.FPS * Rate;
        if (Frame >= Clip.NumFrames)
        {
            Frame = Clip.NumFrames;
            bPlaying = false;
        }
    }
    Clip.Pose(*Athletes, FMath::Min(FMath::FloorToInt(Frame), Clip.NumFrames - 1));
}
