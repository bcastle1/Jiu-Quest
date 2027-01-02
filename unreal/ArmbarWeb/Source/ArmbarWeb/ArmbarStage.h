#pragma once

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "GameFramework/HUD.h"
#include "GameFramework/Pawn.h"
#include "ArmbarClip.h"
#include "ArmbarStage.generated.h"

class UCameraComponent;

UCLASS()
class AArmbarGameMode : public AGameModeBase
{
    GENERATED_BODY()
public:
    AArmbarGameMode();
};

UCLASS()
class AArmbarStage : public APawn
{
    GENERATED_BODY()
public:
    AArmbarStage();
    virtual void BeginPlay() override;
    virtual void Tick(float DeltaSeconds) override;

private:
    friend class AArmbarHUD;
#if WITH_EDITOR
    void CaptureStudies();
#endif
    UPROPERTY() TObjectPtr<UCameraComponent> Camera;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> Athletes;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> Mat;

    bool bLobby = false;
    bool bLobbyLoaded = false;
    TArray<FVector3f> LobbyPositions, LobbyNormals;
    TArray<FVector> LobbyPoints, LobbyDirections;
    void TickLobby();
    bool LoadLobbyMesh(UProceduralMeshComponent& Mesh, int32 Part, int32 Vertices, int32 Indices);

    FArmbarClip Clip;
    FString Failure;
    float Frame = 0.f;
    float Rate = 1.f;
    bool bPlaying = true;
    bool bInputReady = false;
    float ViewYaw = 25.f;
    float ViewPitch = 32.f;
    float Zoom = 1.f;
    FVector2D Pointer;
    float PreviousPinch = 0.f;
    enum class EDrag : uint8 { None, Orbit, Scrub, Button };
    EDrag Drag = EDrag::None;

    void BuildFloor();
    void ReadControls(APlayerController& Player, int32 Width, int32 Height, float DeltaSeconds);
    void TogglePlayback();
    void UpdateCamera(int32 Width, int32 Height);
};

UCLASS()
class AArmbarHUD : public AHUD
{
    GENERATED_BODY()
public:
    virtual void DrawHUD() override;

private:
    int32 RenderedFrames = 0;
    double WindowStarted = 0;
    int32 DisplayFPS = 0;
};
