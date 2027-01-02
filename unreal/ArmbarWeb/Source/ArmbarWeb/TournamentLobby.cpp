#include "ArmbarStage.h"
#include "Camera/CameraComponent.h"
#include "GameFramework/PlayerController.h"
#if defined(__EMSCRIPTEN__)
#include <emscripten/emscripten.h>
#endif

// The local game shell supplies the same dressed mesh, pose and camera as
// the WebGL player. Convert its Y-up centimetres to Unreal's X-forward axes.
static FVector LobbyPoint(const FVector3f& P)
{
    return FVector(-P.Z, P.X, P.Y);
}

bool AArmbarStage::LoadLobbyMesh(UProceduralMeshComponent& Mesh, int32 Part, int32 Vertices, int32 Indices)
{
#if defined(__EMSCRIPTEN__)
    if (Vertices <= 0 || Vertices > 600000 || Indices <= 0 || Indices > 3600000 || Indices % 3) return false;
    TArray<FColor> Colors;
    TArray<int32> Triangles;
    Colors.SetNumUninitialized(Vertices);
    Triangles.SetNumUninitialized(Indices);
    LobbyPositions.SetNumUninitialized(Vertices);
    LobbyNormals.SetNumUninitialized(Vertices);
    LobbyPoints.SetNumUninitialized(Vertices);
    LobbyDirections.SetNumUninitialized(Vertices);
    const int Loaded = MAIN_THREAD_EM_ASM_INT({
        var app = globalThis['parent']['jqLobby'];
        return app && app['mesh'](HEAPU8.buffer, $0, Number($1), Number($2), Number($3), Number($4)) ? 1 : 0;
    }, Part, LobbyPositions.GetData(), LobbyNormals.GetData(), Colors.GetData(), Triangles.GetData());
    if (!Loaded) return false;
    for (int32 I : Triangles) if (uint32(I) >= uint32(Vertices)) return false;
    for (int32 I = 0; I < Vertices; ++I)
    {
        LobbyPoints[I] = LobbyPoint(LobbyPositions[I]);
        LobbyDirections[I] = LobbyPoint(LobbyNormals[I]);
    }
    Mesh.CreateMeshSection(0, LobbyPoints, Triangles, LobbyDirections, {}, Colors, {}, false);
    return true;
#else
    return false;
#endif
}

void AArmbarStage::TickLobby()
{
#if defined(__EMSCRIPTEN__)
    if (!Failure.IsEmpty()) return;
    if (!bLobbyLoaded)
    {
        int32 Sizes[4] = {};
        const int Ready = MAIN_THREAD_EM_ASM_INT({
            var app = globalThis['parent']['jqLobby'];
            return app && app['sizes'](HEAPU8.buffer, Number($0)) ? 1 : 0;
        }, &Sizes[0]);
        if (!Ready) return;
        if (!LoadLobbyMesh(*Mat, 0, Sizes[0], Sizes[1]) || !LoadLobbyMesh(*Athletes, 1, Sizes[2], Sizes[3]))
        {
            Failure = TEXT("Lobby geometry unavailable");
            MAIN_THREAD_ASYNC_EM_ASM({ globalThis['parent']['jqLobby']?.['fail']('geometry'); });
            return;
        }
        bLobbyLoaded = true;
    }
    float View[11] = {};
    const int Changed = MAIN_THREAD_EM_ASM_INT({
        var app = globalThis['parent']['jqLobby'];
        return app ? app['frame'](HEAPU8.buffer, Number($0), Number($1), Number($2)) : 0;
    }, &View[0], LobbyPositions.GetData(), LobbyNormals.GetData());
    if (!Changed) return;
    if (Changed > 1)
    {
        for (int32 I = 0; I < LobbyPoints.Num(); ++I)
        {
            LobbyPoints[I] = LobbyPoint(LobbyPositions[I]);
            LobbyDirections[I] = LobbyPoint(LobbyNormals[I]);
        }
        Athletes->UpdateMeshSection(0, LobbyPoints, LobbyDirections, {}, {}, {});
    }
    Athletes->SetRelativeLocationAndRotation(FVector(-View[2], View[0], View[1]), FRotator(0, View[3], 0));
    const FVector Eye(-View[6], View[4], View[5]);
    const FVector Aim(-View[9], View[7], View[8]);
    // The Entry map's PlayerStart can be above and off-centre from the
    // world origin. Use the stage space of both meshes for the camera too.
    Camera->SetRelativeLocationAndRotation(Eye, (Aim-Eye).Rotation());
    Camera->SetFieldOfView(View[10]);
#endif
}
