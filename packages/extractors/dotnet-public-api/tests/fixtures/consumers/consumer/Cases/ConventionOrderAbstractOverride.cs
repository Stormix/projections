using Lib;

namespace Cases;

internal static class ConventionOrderAbstractOverride
{
    private sealed unsafe class Derived : ConventionOrderAbstract
    {
        public override void M(delegate* unmanaged[Cdecl, SuppressGCTransition]<int, void>[] p) { }
    }

    public static void Run()
    {
        ConventionOrderAbstract derived = new Derived();
        unsafe
        {
            derived.M(null);
        }
    }
}
