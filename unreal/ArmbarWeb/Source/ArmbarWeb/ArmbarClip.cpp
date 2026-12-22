#include "ArmbarClip.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"

bool FArmbarClip::Load(const FString& File, bool bBlue)
{
    struct FHeader
    {
        char Magic[4];
        uint32 Version, Frames;
        float SampleRate;
        uint32 Vertices, Indices, Bones;
    };
    static_assert(sizeof(FHeader) == 28 && sizeof(FVertex) == 52 && sizeof(FBone) == 48);
    TArray<uint8> Bytes;
    if (!FFileHelper::LoadFileToArray(Bytes, *File) || Bytes.Num() < int32(sizeof(FHeader)))
    {
        return false;
    }
    FHeader H;
    FMemory::Memcpy(&H, Bytes.GetData(), sizeof(H));
    if (FMemory::Memcmp(H.Magic, "JQAB", 4) || (H.Version != 1 && H.Version != 2) ||
        H.Frames < 2 || H.Frames > 4096 || !(H.SampleRate >= 1 && H.SampleRate <= 120) ||
        H.Vertices == 0 || H.Vertices > 500000 || H.Indices == 0 || H.Indices > 3000000 ||
        H.Indices % 3 != 0 || H.Bones == 0 || H.Bones > 1024)
    {
        return false;
    }
    const int64 VertexBytes = int64(H.Vertices) * sizeof(FVertex);
    const int64 IndexBytes = int64(H.Indices) * sizeof(int32);
    const int64 PoseBytes = int64(H.Frames) * H.Bones * sizeof(FBone);
    // Version 2 keeps the common uniforms in two shared mesh files. Each take
    // contains only its skinning palette, title and camera track.
    TArray<uint8> Geometry;
    const uint8* Data = Bytes.GetData() + sizeof(H);
    const uint8* Motion = nullptr;
    const uint8* Alternate = nullptr;
    if (H.Version == 2)
    {
        struct FTake { char Title[64]; float Yaw, Pitch; uint32 Detailed; };
        static_assert(sizeof(FTake) == 76 && sizeof(FVector4f) == 16);
        const int64 CameraBytes = int64(H.Frames) * sizeof(FVector4f);
        if (int64(sizeof(H) + sizeof(FTake)) + CameraBytes + PoseBytes != Bytes.Num()) return false;
        FTake Take;
        FMemory::Memcpy(&Take, Data, sizeof(Take));
        Take.Title[63] = 0;
        Title = UTF8_TO_TCHAR(Take.Title);
        Yaw = Take.Yaw;
        Pitch = Take.Pitch;
        Framing.SetNumUninitialized(H.Frames);
        FMemory::Memcpy(Framing.GetData(), Data + sizeof(Take), CameraBytes);
        Motion = Data + sizeof(Take) + CameraBytes;
        if (Take.Detailed == 2)
        {
            if (H.Bones != 134 || !Dress(FPaths::GetPath(File) / TEXT("Wardrobe"), bBlue)) return false;
        }
        else
        {
            const FString Geo = FPaths::GetPath(File) / (Take.Detailed ? TEXT("styled.geo") : TEXT("uniform.geo"));
            if (!FFileHelper::LoadFileToArray(Geometry, *Geo) ||
                Geometry.Num() != VertexBytes + IndexBytes + 4LL * H.Vertices) return false;
            Data = Geometry.GetData();
            if (bBlue) Alternate = Data + VertexBytes + IndexBytes;
        }
    }
    else
    {
        if (int64(sizeof(H)) + VertexBytes + IndexBytes + PoseBytes != Bytes.Num()) return false;
        Motion = Data + VertexBytes + IndexBytes;
    }
    if (Rest.IsEmpty())
    {
        Rest.SetNumUninitialized(H.Vertices);
        Triangles.SetNumUninitialized(H.Indices);
        FMemory::Memcpy(Rest.GetData(), Data, VertexBytes);
        FMemory::Memcpy(Triangles.GetData(), Data + VertexBytes, IndexBytes);
    }
    Poses.SetNumUninitialized(H.Frames * H.Bones);
    FMemory::Memcpy(Poses.GetData(), Motion, PoseBytes);

    for (int32 Index : Triangles)
    {
        if (!Rest.IsValidIndex(Index)) return false;
    }
    for (const FBone& Bone : Poses)
    {
        for (const auto& Row : Bone.Rows)
            for (float Value : Row)
                if (!FMath::IsFinite(Value)) return false;
    }
    Colors.Reserve(Rest.Num());
    for (const FVertex& V : Rest)
    {
        float Sum = 0;
        for (int32 K = 0; K < 4; ++K)
        {
            if (V.Joint[K] >= H.Bones || !(V.Weight[K] >= 0 && V.Weight[K] <= 1)) return false;
            Sum += V.Weight[K];
        }
        if (!FMath::IsNearlyEqual(Sum, 1.f, 0.002f)) return false;
        for (int32 K = 0; K < 3; ++K)
            if (!FMath::IsFinite(V.P[K]) || !FMath::IsFinite(V.N[K])) return false;

        // The GPU reads vertex colors as linear UNORM. The file stores sRGB.
        const uint8* C = Alternate ? Alternate + 4 * Colors.Num() : V.RGBA;
        const FColor RGB(C[0], C[1], C[2], C[3]);
        Colors.Add(FLinearColor::FromSRGBColor(RGB).ToFColor(false));
    }
    NumFrames = H.Frames;
    FPS = H.SampleRate;
    BoneCount = H.Bones;
    Points.SetNumUninitialized(Rest.Num());
    Normals.SetNumUninitialized(Rest.Num());
    Tangents.SetNum(Rest.Num());

    if (Framing.Num() == NumFrames) return true;
    // Sample the entire take once so changing the pose never zooms the camera.
    for (int32 F = 0; F < NumFrames; F += 6)
    {
        for (int32 I = 0; I < Rest.Num(); I += 31)
        {
            FVector3f P, N;
            Skin(F, I, P, N);
            StageBounds += FVector(P);
        }
    }
    return true;
}

void FArmbarClip::Skin(int32 Frame, int32 Index, FVector3f& P, FVector3f& N) const
{
    const FVertex& V = Rest[Index];
    const FBone* Bones = Poses.GetData() + Frame * BoneCount;
    P = N = FVector3f::ZeroVector;
    for (int32 K = 0; K < 4; ++K)
    {
        const float W = V.Weight[K];
        if (W == 0) continue;
        const FBone& Bone = Bones[V.Joint[K]];
        for (int32 Axis = 0; Axis < 3; ++Axis)
        {
            const float* M = Bone.Rows[Axis];
            P[Axis] += W * (M[0]*V.P[0] + M[1]*V.P[1] + M[2]*V.P[2] + M[3]);
            N[Axis] += W * (M[0]*V.N[0] + M[1]*V.N[1] + M[2]*V.N[2]);
        }
    }
}

void FArmbarClip::Pose(UProceduralMeshComponent& Mesh, int32 Frame)
{
    if (DisplayFrame == Frame || Frame < 0 || Frame >= NumFrames) return;
    for (int32 I = 0; I < Rest.Num(); ++I)
    {
        FVector3f P, N;
        Skin(Frame, I, P, N);
        Points[I] = FVector(P);
        Normals[I] = FVector(N.GetSafeNormal(UE_SMALL_NUMBER, FVector3f::UpVector));
        const FVector& Z = Normals[I];
        const FVector& Axis = FMath::Abs(Z.Z) < .98 ? FVector::UpVector : FVector::ForwardVector;
        Tangents[I].TangentX = FVector::CrossProduct(Axis, Z).GetSafeNormal();
    }
    if (DisplayFrame == INDEX_NONE)
    {
        Mesh.CreateMeshSection(0, Points, Triangles, Normals, {}, Colors, Tangents, false);
    }
    else
    {
        Mesh.UpdateMeshSection(0, Points, Normals, {}, {}, Tangents);
    }
    DisplayFrame = Frame;
}
