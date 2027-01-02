#include "ArmbarClip.h"
#include "SleeveBend.h"
#include "Misc/CommandLine.h"
#include "Misc/FileHelper.h"
#include "Misc/Parse.h"
#include "Misc/Paths.h"
#if defined(__EMSCRIPTEN__)
#include <emscripten/emscripten.h>
#endif

namespace
{
    const TCHAR* const DefaultCast[2] = {
        TEXT("original.fringe.none.lion.08090d.0.d99b71.17151a.f8fbff.f8fbff.d99b71"),
        TEXT("tuya.curly-bob.none.phoenix.8b3ffc.0.b47a52.3b251b.112a58.112a58.b47a52")
    };

    bool ReadLook(const FString& Spec, TArray<FString>& Fields)
    {
        if (Spec.Len() > 190 || Spec.ParseIntoArray(Fields, TEXT("."), false) != 11) return false;
        for (int32 I = 0; I < 11; ++I)
        {
            const FString& Value = Fields[I];
            if (I < 4)
            {
                if (Value.IsEmpty() || Value.Len() > 32) return false;
                for (TCHAR C : Value)
                    if (!(C >= 'a' && C <= 'z') && !(C >= '0' && C <= '9') && C != '-') return false;
            }
            else if (I == 5)
            {
                if (Value.Len() != 1 || Value[0] < '0' || Value[0] > '4') return false;
            }
            else
            {
                if (Value.Len() != 6) return false;
                for (TCHAR C : Value)
                    if (!FChar::IsHexDigit(C)) return false;
            }
        }
        return true;
    }
}

// A part is authored once in bind space. Role zero drives the technique and
// role one receives it. Each keeps its own face, clothes, rank and eye joints.
bool FArmbarClip::Dress(const FString& Folder, bool bBlue)
{
    for (int32 Actor = 0; Actor < 2; ++Actor)
    {
        const int32 Side = Actor ^ int32(bBlue);
        FString Spec;
        FParse::Value(FCommandLine::Get(), Side ? TEXT("-JQRival=") : TEXT("-JQPlayer="), Spec);
        const int32 Start = Rest.Num(), BaseIndex = Triangles.Num();
        auto Assemble = [&](const FString& Description)
        {
            TArray<FString> F;
            if (!ReadLook(Description, F)) return false;
            auto Part = [&](const FString& Name, FColor Target = FColor::White, FColor Base = FColor::White)
            {
                TArray<uint8> Data;
                if (!FFileHelper::LoadFileToArray(Data, *(Folder / (Name + TEXT(".part")))) || Data.Num() < 8) return false;
                uint32 NV, NI;
                FMemory::Memcpy(&NV, Data.GetData(), 4);
                FMemory::Memcpy(&NI, Data.GetData() + 4, 4);
                if (!NV || NV > 250000 || !NI || NI > 1500000 || NI % 3 ||
                    8LL + NV * sizeof(FVertex) + NI * 4LL != uint64(Data.Num())) return false;
                const int32 First = Rest.AddUninitialized(NV);
                FMemory::Memcpy(Rest.GetData() + First, Data.GetData() + 8, NV * sizeof(FVertex));
                const float Gain[3] = {float(Target.R) / FMath::Max<int32>(Base.R, 1),
                    float(Target.G) / FMath::Max<int32>(Base.G, 1), float(Target.B) / FMath::Max<int32>(Base.B, 1)};
                for (int32 I = First; I < Rest.Num(); ++I)
                {
                    FVertex& V = Rest[I];
                    for (uint16& Joint : V.Joint)
                    {
                        if (Joint >= 67) return false;
                        Joint = Joint < 65 ? Joint + Actor * 65 : Joint - 65 + 130 + Actor * 2;
                    }
                    if (V.RGBA[3] == 255)
                        for (int32 K = 0; K < 3; ++K)
                            V.RGBA[K] = uint8(FMath::Min(255, FMath::RoundToInt(V.RGBA[K] * Gain[K])));
                    V.RGBA[3] = 255;
                }
#if defined(__EMSCRIPTEN__)
                // Sample Profile once on the fitted rest mesh. Only the RGB
                // changes, so the eye, jaw and hair joints keep their motion.
                // Use the roster side even when the opponent leads the take.
                const bool bGroom = Name.StartsWith(TEXT("hair-"));
                if (bGroom || Name.StartsWith(TEXT("face-")) || Name.StartsWith(TEXT("beard-")))
                {
                    static_assert(sizeof(FVertex) == 52);
                    MAIN_THREAD_EM_ASM({
                        if (typeof window !== 'undefined' && window['jqProfileVertices']) {
                            const vertices = new Uint8Array(HEAPU8.buffer, Number($0), $1 * 52);
                            window['jqProfileVertices'](vertices, $2, UTF8ToString($3), !!$4);
                        }
                    }, Rest.GetData() + First, int32(NV), Side, TCHAR_TO_UTF8(*F[0]), int32(bGroom));
                }
#endif
                const int32 Index = Triangles.AddUninitialized(NI);
                FMemory::Memcpy(Triangles.GetData() + Index, Data.GetData() + 8 + NV * sizeof(FVertex), NI * 4);
                for (int32 I = Index; I < Triangles.Num(); ++I)
                {
                    if (uint32(Triangles[I]) >= NV) return false;
                    Triangles[I] += First;
                }
                if (Name == TEXT("body"))
                {
                    TArray<FWristSample>& Samples = Wrists[Actor];
                    Samples.Reset();
                    for (int32 I = First; I < Rest.Num(); ++I)
                    {
                        const float* P = Rest[I].P;
                        const double D = 70.64873 - FMath::Abs(P[0]);
                        if (D <= -3.6 || D >= 7.8) continue;
                        const double Y = P[1]+39.24, Z = P[2]-142.547;
                        const double Fade = FSleeveBend::Ease((D+3.6)/3.6)*FSleeveBend::Ease((7.8-D)/5.8)
                            * FSleeveBend::Ease((4.6-FMath::Sqrt(Y*Y+Z*Z))/1.8);
                        if (Fade > 0.) Samples.Add(FWristSample{I, P[0] > 0 ? 0 : 1, Y*Fade, Z*Fade});
                    }
                }
                if (Name == TEXT("jacket"))
                {
                    Jackets[Actor] = { First, Rest.Num(), Index, Triangles.Num() };
                    // The skirt flares as far out as the upper sleeves. Follow
                    // the triangles from each forearm back to its shoulder seam.
                    TArray<uint8>& Panel = SleevePanels[Actor];
                    Panel.SetNumUninitialized(NV);
                    for (int32 I = First; I < Rest.Num(); ++I)
                        Panel[I-First] = FMath::Abs(Rest[I].P[0]) > 50.f;
                    bool bChanged;
                    do
                    {
                        bChanged = false;
                        for (int32 I = Index; I < Triangles.Num(); I += 3)
                        {
                            const int32 A = Triangles[I]-First, B = Triangles[I+1]-First, C = Triangles[I+2]-First;
                            if (Panel[A] == Panel[B] && Panel[B] == Panel[C]) continue;
                            Panel[A] = Panel[B] = Panel[C] = 1;
                            bChanged = true;
                        }
                    } while (bChanged);
                }
                return true;
            };
            auto Color = [&](int32 Field) { return FColor::FromHex(F[Field]); };
            const FColor Grey(128, 128, 128), Cloth(245, 245, 245);
            if (!Part(TEXT("body"), Color(6), FColor(160, 160, 160)) ||
                !Part(TEXT("jacket"), Color(8), Cloth) || !Part(TEXT("pants"), Color(9), Cloth) ||
                !Part(TEXT("belt"), Color(4), Grey) ||
                !Part(TEXT("face-") + F[0], Color(6), Color(10))) return false;
            if (F[1] != TEXT("shaved") && !Part(TEXT("hair-") + F[1], Color(7), Grey)) return false;
            if (F[2] != TEXT("none") && !Part(TEXT("beard-") + F[0] + TEXT("-") + F[2], Color(7), Grey)) return false;
            if (F[3] != TEXT("none") && !Part(TEXT("patch-") + F[3])) return false;
            const int32 Stripes = FCString::Atoi(*F[5]);
            for (int32 I = 1; I <= Stripes; ++I)
                if (!Part(FString::Printf(TEXT("stripe-%d"), I))) return false;
            return true;
        };
        if (Spec.IsEmpty() || !Assemble(Spec))
        {
            Rest.SetNum(Start);
            Triangles.SetNum(BaseIndex);
            if (!Assemble(DefaultCast[Side])) return false;
        }
    }
    return true;
}
