#pragma once

#include "CoreMinimal.h"
#include "ProceduralMeshComponent.h"

// JQAB v1 stores four influences per vertex. Both players share a timeline
// and a world origin. The packer has already folded in the inverse bind pose.
class FArmbarClip
{
public:
    bool Load(const FString& File, bool bBlue = false);
    // Each sample has a smoothed point of interest and a framing radius.
    TArray<FVector4f> Framing;
    FString Title = TEXT("Straight Arm Lock");
    float Yaw = 25.f;
    float Pitch = 32.f;
    void Pose(UProceduralMeshComponent& Mesh, int32 Frame);
    int32 NumFrames = 0;
    float FPS = 0;
    FBox StageBounds{ForceInit};

private:
    struct FVertex
    {
        float P[3], N[3];
        uint8 RGBA[4];
        uint16 Joint[4];
        float Weight[4];
    };
    struct FBone
    {
        float Rows[3][4];
    };
    struct FJacket { int32 First, End, Index, IndexEnd; };
    FJacket Jackets[2] = {};
    TArray<uint8> SleevePanels[2];
    struct FWristSample { int32 Index, Side; double Y, Z; };
    TArray<FWristSample> Wrists[2];
    void FitWrists(int32 Frame, int32 Actor, const FBone* Bones);
    FString TakeName;
    TArray<FVector> SleeveNormals;
    void Drape(int32 Frame);

    TArray<FVertex> Rest;
    TArray<FBone> Poses;
    TArray<int32> Triangles;
    TArray<FColor> Colors;
    TArray<FVector> Points, Normals;
    TArray<FProcMeshTangent> Tangents;
    int32 BoneCount = 0;
    int32 DisplayFrame = INDEX_NONE;

    bool Dress(const FString& Folder, bool bBlue);
    void Skin(int32 Frame, int32 Index, FVector3f& P, FVector3f& N) const;
};
