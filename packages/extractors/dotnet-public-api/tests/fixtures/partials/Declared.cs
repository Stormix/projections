using System;

namespace Partials;

/// <summary>Declared here first, and again in More.cs: its evidence keeps the compiler's order, this file first.</summary>
public partial class Widget
{
    public const double Ratio = 0.1;

    public string First { get; init; } = "";

    protected internal event EventHandler? Changed;

    public partial class Inner
    {
        public void A() { }
    }
}

public unsafe class Pointers
{
    public void Call(delegate* unmanaged[Cdecl]<int, void> callback) { }

    public static explicit operator delegate*<int>(Pointers pointers) => null;
}

public interface IThing<in T>
{
    void Take(T value, ref int count, out string said, params object[] rest);
}

public enum Color : byte
{
    Red = 1,
    Green = 2,
}
