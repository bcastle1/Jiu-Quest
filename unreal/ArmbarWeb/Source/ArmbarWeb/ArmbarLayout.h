#pragma once

#include "CoreMinimal.h"

// Drawing and input use the same viewport coordinates, including on touch screens.
struct FArmbarLayout
{
    float Scale, Margin, TimelineY, ButtonY, Pitch;
    explicit FArmbarLayout(float Width, float Height)
    {
        Scale = FMath::Min(Width / 320.f, FMath::Clamp(Height / 720.f, .8f, 2.5f));
        Margin = 16.f * Scale;
        TimelineY = Height - 67.f * Scale;
        ButtonY = Height - 48.f * Scale;
        Pitch = FMath::Min((Width - 2.f * Margin) / 4.f, 104.f * Scale);
    }
};
