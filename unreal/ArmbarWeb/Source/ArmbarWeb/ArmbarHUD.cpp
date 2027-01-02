#include "ArmbarStage.h"
#include "ArmbarLayout.h"
#include "Engine/Canvas.h"
#include "Engine/Engine.h"
#include "GameFramework/PlayerController.h"
#include "HAL/PlatformTime.h"
#if defined(__EMSCRIPTEN__)
#include <emscripten/emscripten.h>
#endif

void AArmbarHUD::DrawHUD()
{
    Super::DrawHUD();
    if (!Canvas || !PlayerOwner || Canvas->SizeX <= 0 || Canvas->SizeY <= 0) return;
    const auto* Stage = Cast<AArmbarStage>(PlayerOwner->GetPawn());
    if (!Stage || Stage->bLobby) return;

    const double Now = FPlatformTime::Seconds();
    if (WindowStarted == 0) WindowStarted = Now;
    else ++RenderedFrames;
    if (Now - WindowStarted >= .5)
    {
        DisplayFPS = FMath::RoundToInt(RenderedFrames / (Now - WindowStarted));
        RenderedFrames = 0;
        WindowStarted = Now;
    }

    const float W = Canvas->SizeX, H = Canvas->SizeY;
    const FArmbarLayout L(W, H);
    const float S = L.Scale;
    const FLinearColor Panel(.006f, .010f, .018f, .91f);
    const FLinearColor Surface(.024f, .043f, .064f);
    const FLinearColor Gold(.82f, .54f, .2f);
    const FLinearColor White(.87f, .92f, .98f);
    const FLinearColor Ash(.45f, .55f, .64f);
    auto Label = [this](const FString& Text, float X, float Y, float Size, float Limit,
                        const FLinearColor& Color, float Horizontal = 0.f)
    {
        UFont* Font = UEngine::GetMediumFont();
        float TW = 0, TH = 0;
        GetTextSize(Text, TW, TH, Font, 1.f);
        const float Scale = FMath::Min(Size / FMath::Max(1.f, TH), Limit / FMath::Max(1.f, TW));
        DrawText(Text, Color, X - TW * Scale * Horizontal, Y - TH * Scale * .5f, Font, Scale);
    };
    DrawRect(Panel, 0, 0, W, 46*S);
    DrawRect(Gold, L.Margin, 13*S, 3*S, 20*S);
    Label(TEXT("JIUQUEST"), L.Margin + 10*S, 23*S, 16*S, 75*S, Gold);
    Label(Stage->Clip.Title, L.Margin + 98*S, 23*S, 17*S, W > 800*S ? W * .5f - 132*S : W - 202*S, White);
    if (W > 800*S)
        Label(TEXT("Drag to orbit      Scroll or pinch to zoom"), W*.5f, 23*S, 14*S, W*.36f, Ash);
    Label(DisplayFPS > 0 ? FString::Printf(TEXT("%d FPS"), DisplayFPS) : TEXT("... FPS"),
        W - L.Margin, 23*S, 16*S, 67*S, White, 1.f);

    if (!Stage->Failure.IsEmpty())
    {
        Label(Stage->Failure, W*.5f, H*.5f, 20*S, W - 2*L.Margin, Gold, .5f);
        return;
    }
    if (!Stage->Clip.NumFrames) return;

#if defined(__EMSCRIPTEN__)
    // Sample engine draws independently of the browser's animation loop.
    static uint32 Draws = 0;
    static int32 LastFrame = -1;
    static bool WasPlaying = false;
    const int32 Current = FMath::Min(Stage->Clip.NumFrames, FMath::FloorToInt(Stage->Frame) + 1);
    ++Draws;
    if (Draws == 1 || RenderedFrames == 0 || Stage->bPlaying != WasPlaying ||
        (!Stage->bPlaying && Current != LastFrame))
    {
        emscripten_log(EM_LOG_CONSOLE, "JQ_HUD %u %.3f %d %d", Draws, Now * 1000.0, Current, int(Stage->bPlaying));
        LastFrame = Current;
        WasPlaying = Stage->bPlaying;
    }
#endif

    DrawRect(Panel, 0, L.TimelineY - L.Margin, W, H - L.TimelineY + L.Margin);
    const float Fraction = FMath::Min(1.f, Stage->Frame / (Stage->Clip.NumFrames - 1));
    const float Length = W - 2*L.Margin;
    DrawRect(Surface, L.Margin, L.TimelineY - 2*S, Length, 4*S);
    DrawRect(Gold, L.Margin, L.TimelineY - 2*S, Length * Fraction, 4*S);
    DrawRect(White, L.Margin + Length * Fraction - 2*S, L.TimelineY - 6*S, 4*S, 12*S);

    const TCHAR* Buttons[] = {
        Stage->bPlaying ? TEXT("Pause") : TEXT("Play"), TEXT("Replay"),
        Stage->Rate == 1.f ? TEXT("1x") : (Stage->Rate == .5f ? TEXT("0.5x") : TEXT("0.25x")),
        TEXT("Fit view")
    };
    for (int32 I = 0; I < 4; ++I)
    {
        const float X = L.Margin + I*L.Pitch;
        DrawRect(I == 0 ? Gold : Surface, X, L.ButtonY, L.Pitch - 6*S, 36*S);
        Label(Buttons[I], X + .5f*L.Pitch - 3*S, L.ButtonY + 18*S, 16*S,
            L.Pitch - 12*S, I == 0 ? Panel : White, .5f);
    }
    if (W > 620*S)
    {
        const int32 Number = FMath::Min(Stage->Clip.NumFrames, FMath::FloorToInt(Stage->Frame) + 1);
        Label(FString::Printf(TEXT("%.2f s     Frame %d / %d"), Stage->Frame / Stage->Clip.FPS,
            Number, Stage->Clip.NumFrames), W - L.Margin, L.ButtonY + 18*S, 16*S, W - 462*S, White, 1.f);
    }
}
