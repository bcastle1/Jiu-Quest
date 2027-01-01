#include "ArmbarClip.h"
#include "SleeveBend.h"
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
            TakeName = FPaths::GetBaseFilename(File);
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


// The grip fits are keyed in original take space, before actor colour swaps.
// Distances are in centimetres, as in the recorded palette.
struct FSleevePressure
{
    const char* Take;
    int32 Actor, Side, Frame;
    double X, Y, Z, ForeX, ForeY, ForeZ;
};

// Keep the fitted section in sync with src/unreal/wristVolume.js. The local
// hand joints are 8 (left) and 32 (right), regardless of wardrobe swaps.
void FArmbarClip::FitWrists(int32 Frame, int32 Actor, const FBone* Bones)
{
    struct FContact { const char* Take; int32 Role, Hand, First, Last; double Limit; };
    static const FContact Contacts[] = {
#include "WristContacts.inl"
    };
    double Strength[2] = {1., 1.};
    for (const FContact& C : Contacts)
    {
        const int32 Gap = FMath::Max(C.First-Frame, Frame-C.Last);
        if (Gap >= 6 || C.Role != Actor || TakeName != UTF8_TO_TCHAR(C.Take)) continue;
        double& Weight = Strength[C.Hand == 32];
        Weight = FMath::Min(Weight, C.Limit+(1.-C.Limit)*FSleeveBend::Ease(Gap/6.));
    }

    FVector DeltaY[2], DeltaZ[2];
    for (int32 Side = 0; Side < 2; ++Side)
    {
        const int32 Hand = Side ? 32 : 8;
        const auto Mid = [&](int32 Column)
        {
            return .5*(FSleeveBend::Axis(Bones[Hand-1].Rows, Column) + FSleeveBend::Axis(Bones[Hand].Rows, Column));
        };
        // Extract the closest orthogonal pair from the blended cross-section.
        const FVector Y = Mid(1), Z = Mid(2);
        const FVector Axis = FVector::CrossProduct(Y,Z).GetSafeNormal();
        const FVector U = (Y+FVector::CrossProduct(Z,Axis)).GetSafeNormal();
        DeltaY[Side] = Strength[Side]*(1.21*U-Y);
        DeltaZ[Side] = Strength[Side]*(1.32*FVector::CrossProduct(Axis,U)-Z);
    }
    for (const FWristSample& S : Wrists[Actor])
    {
        FVector& Point = Points[S.Index];
        FVector Delta = DeltaY[S.Side]*S.Y + DeltaZ[S.Side]*S.Z;
        Delta.Z = FMath::Max(FMath::Min(0., -2.94-Point.Z), Delta.Z);
        Point += Delta;
    }
}

void FArmbarClip::Drape(int32 Frame)
{
    static const FSleevePressure Contacts[] = {
#include "SleeveContacts.inl"
    };

    for (int32 Actor = 0; Actor < 2; ++Actor)
    {
        const FJacket& J = Jackets[Actor];
        if (!J.End) continue;
        const FBone* M = Poses.GetData() + Frame*BoneCount + Actor*65;
        FitWrists(Frame, Actor, M);
        const FSleeveBend Left(M[6].Rows, M[7].Rows, 1.);
        const FSleeveBend Right(M[30].Rows, M[31].Rows, -1.);
        const FSleevePressure* Pairs[2] = {};
        for (const FSleevePressure& Row : Contacts)
        {
            if (Row.Frame == Frame && Row.Actor == Actor && TakeName == UTF8_TO_TCHAR(Row.Take))
                Pairs[Row.Side < 0] = &Row;
        }

        SleeveNormals.SetNumUninitialized(J.End-J.First);
        for (int32 I = J.First; I < J.End; ++I)
        {
            const float* P = Rest[I].P;
            const double X = FMath::Abs(P[0]);
            SleeveNormals[I-J.First] = FVector::ZeroVector;
            if (X <= 16. || !SleevePanels[Actor][I-J.First]) continue;
            const FSleeveBend& Bend = P[0] > 0 ? Left : Right;
            Bend.Adjust(P,Points[I]);
            if (const FSleevePressure* Row = Pairs[P[0] < 0])
            {
                const FVector Upper(Row->X, Row->Y, Row->Z);
                const FVector Fore(Row->ForeX, Row->ForeY, Row->ForeZ);
                const double W = FSleeveBend::Ease((X-25.)/8.)*FSleeveBend::Ease((63.-X)/7.);
                Points[I] += W*FMath::Lerp(Upper,Fore,FSleeveBend::Ease((X-46.4)/8.));
            }
        }

        // The surface normal must follow the crease in both colour and shadow passes.
        for (int32 K = J.Index; K < J.IndexEnd; K += 3)
        {
            const int32 A = Triangles[K], B = Triangles[K+1], C = Triangles[K+2];
            if (FMath::Abs(FMath::Abs(Rest[A].P[0])-FSleeveBend::Ring) >= 17.) continue;
            const FVector N = FVector::CrossProduct(Points[C]-Points[A], Points[B]-Points[A]);
            SleeveNormals[A-J.First] += N;
            SleeveNormals[B-J.First] += N;
            SleeveNormals[C-J.First] += N;
        }
        for (int32 I = J.First; I < J.End; ++I)
        {
            const double X = Rest[I].P[0], D = FMath::Abs(FMath::Abs(X)-FSleeveBend::Ring);
            if (D >= 14.) continue;
            const double Mix = .8*(X > 0. ? Left : Right).Strength*FSleeveBend::Ease((14.-D)/4.);
            const FVector N = SleeveNormals[I-J.First].GetSafeNormal();
            Normals[I] = FMath::Lerp(Normals[I],N,Mix).GetSafeNormal(UE_SMALL_NUMBER,Normals[I]);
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
    }
    Drape(Frame);
    for (int32 I = 0; I < Rest.Num(); ++I)
    {
        // Match the inline player. Compress only the final 2 mm above the
        // mat, after the wrist and cloth fits. Keep the surface monotonic
        // so folded cuffs and belt layers retain their depth order.
        double& Height = Points[I].Z;
        if (Height < -2.8) Height = -3. + .2 / (1. + 5. * (-2.8 - Height));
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
