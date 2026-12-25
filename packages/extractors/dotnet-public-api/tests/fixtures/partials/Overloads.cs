namespace Partials;

/// <summary>Overloads that differ only in a function pointer's calling convention (#1782), and tuples' names.</summary>
public unsafe class Overloads
{
    public void Direct(delegate* unmanaged[Cdecl]<int, void> p) { }

    public void Array(delegate* unmanaged[Cdecl]<int, void>[] p) { }

    public void Ptr(delegate* unmanaged[Cdecl]<int, void>* p) { }

    public int this[delegate* unmanaged[Cdecl]<int, void> p] => 1;

    public int this[delegate* unmanaged[Cdecl]<int, void>[] p] => 1;

    public int this[delegate* unmanaged[Cdecl]<int, void>* p] => 1;

    public static explicit operator delegate* unmanaged[Cdecl]<int, void>(Overloads c) => null;

    public static explicit operator delegate* unmanaged[Cdecl]<int, void>[](Overloads c) => null;

    public static explicit operator Overloads(delegate* unmanaged[Cdecl]<int, void> p) => null;

    public void Multi(delegate*<void> first, int n, delegate* unmanaged[Cdecl]<int, void>[] p) { }

    public void Direct(delegate* unmanaged[Stdcall]<int, void> p) { }

    public void Array(delegate* unmanaged[Stdcall]<int, void>[] p) { }

    public void Ptr(delegate* unmanaged[Stdcall]<int, void>* p) { }

    public int this[delegate* unmanaged[Stdcall]<int, void> p] => 1;

    public int this[delegate* unmanaged[Stdcall]<int, void>[] p] => 1;

    public int this[delegate* unmanaged[Stdcall]<int, void>* p] => 1;

    public static explicit operator delegate* unmanaged[Stdcall]<int, void>(Overloads c) => null;

    public static explicit operator delegate* unmanaged[Stdcall]<int, void>[](Overloads c) => null;

    public static explicit operator Overloads(delegate* unmanaged[Stdcall]<int, void> p) => null;

    public void Multi(delegate*<void> first, int n, delegate* unmanaged[Stdcall]<int, void>[] p) { }

    public (int Count, string Name) Pair() => default;

    public void Take((int Left, int Right) pair) { }

    public string this[int index, (string Key, int Value) entry] => "";
}
