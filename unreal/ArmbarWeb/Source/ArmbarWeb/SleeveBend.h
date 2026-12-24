#pragma once

#include "CoreMinimal.h"

// Same Z-up, centimetre-space sleeve construction as src/unreal/sleeveBend.js.
struct FSleeveBend
{
    using FRows = const float (&)[3][4];
    FRows Upper;
    FRows Fore;
    static constexpr double Ring = 46.3881;
    static constexpr double Span = 12.;
    static constexpr double ElbowZ = 142.54688;
    double Side, SinHalf, Strength, Start, HalfRoll, Shift;
    FVector Along, Inside, Across, Pivot;

    static double Ease(double Value)
    {
        const double T = FMath::Clamp(Value, 0., 1.);
        return T*T*(3.-2.*T);
    }

    static FVector Axis(FRows M, int32 Column)
    {
        return FVector(M[0][Column], M[1][Column], M[2][Column]);
    }

    static FVector Transform(FRows M, double X, double Y, double Z)
    {
        return Axis(M,0)*X + Axis(M,1)*Y + Axis(M,2)*Z + Axis(M,3);
    }

    FSleeveBend(FRows A, FRows B, double S) : Upper(A), Fore(B), Side(S)
    {
        const FVector U = Axis(A,0).GetSafeNormal()*Side;
        const FVector V = Axis(B,0).GetSafeNormal()*Side;
        Along = (U+V).GetSafeNormal();
        Inside = (V-U).GetSafeNormal();
        Across = FVector::CrossProduct(Along, Inside).GetSafeNormal();
        SinHalf = (V-U).Size()*.5;
        Strength = Ease((2.*SinHalf-.2)/.45);
        Pivot = .5*(Transform(A,Side*46.30115,-40.,ElbowZ) + Transform(B,Side*46.30115,-40.,ElbowZ));
        auto Angle = [&](FRows M)
        {
            return FMath::Atan2(FVector::DotProduct(Across,Axis(M,2)), FVector::DotProduct(Across,Axis(M,1)));
        };
        Start = Angle(A);
        const double Roll = FMath::UnwindRadians(Angle(B)-Start);
        // The wrist can roll just past -180 degrees during Elevator Sweep.
        HalfRoll = .5*(Roll > 2.65 ? Roll-2.*UE_DOUBLE_PI : Roll);
        Shift = 1.85*Ease((SinHalf-.86)/.08)*Ease((.49-FMath::Abs(HalfRoll))/.29);
    }

    void Adjust(const float* Rest, FVector& P) const
    {
        const double D = Side*Rest[0]-Ring;
        const double Distance = FMath::Abs(D);
        if (Strength == 0. || Distance >= 27.) return;
        const double Floor = FMath::Min(P.Z, -2.54);
        const double Sign = D < 0. ? -1. : 1.;
        if (Distance < Span)
        {
            const double T = Distance/Span;
            const double Theta = Start+HalfRoll*(1.+Sign*T);
            const double Y = Rest[1]+40., Z = Rest[2]-ElbowZ;
            const double Scale = .895+.11*Ease((.64-SinHalf)/.21)-.47*T;
            const double Radial = Scale*Side*(Y*FMath::Sin(Theta)-Z*FMath::Cos(Theta));
            const double Lateral = Scale*(Y*FMath::Cos(Theta)+Z*FMath::Sin(Theta));
            const double Bow = Radial+T*SinHalf*(2.46*FMath::Min(0.,Radial)-3.);
            const double Turn = Sign*HalfRoll*(1.-T);
            const FVector End = Transform(D < 0. ? Upper : Fore, Side*(Ring+Span*Sign),
                Y*FMath::Cos(Turn)-Z*FMath::Sin(Turn)-40., Y*FMath::Sin(Turn)+Z*FMath::Cos(Turn)+ElbowZ);
            const double Round = -.95*T*(1.-T)*FMath::Pow(SinHalf,8.)*FMath::Min(0.,Radial)*Sign;
            P += Strength*((1.-T)*(Pivot+Inside*Bow+Across*Lateral)+T*End+Along*Round-P);
        }
        // Soft contact across the bisector keeps the two layers apart
        // without flattening the folds or driving a posted elbow into the mat.
        const double Offset = FVector::DotProduct(P-Pivot, Along);
        const double Depth = .115*Distance-Sign*(Offset-Shift*Ease((Distance-5.)/10.));
        const double Soft = .12*FMath::Min(10.,Distance)*Ease((Depth+3.)/3.);
        P += Along*(.5*Sign*(Depth+FMath::Sqrt(Depth*Depth+Soft*Soft))*Strength*Ease((27.-Distance)/5.));
        P.Z = FMath::Max(Floor,P.Z);
    }
};
