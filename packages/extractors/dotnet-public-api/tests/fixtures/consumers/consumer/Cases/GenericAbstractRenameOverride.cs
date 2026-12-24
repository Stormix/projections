using Lib;

namespace Cases;

internal static class GenericAbstractRenameOverride
{
    private sealed class Derived : GenericAbstractRename
    {
        public override T M<T>(T p) => p;
    }

    public static void Run()
    {
        GenericAbstractRename derived = new Derived();
        _ = derived.M(1);
    }
}
