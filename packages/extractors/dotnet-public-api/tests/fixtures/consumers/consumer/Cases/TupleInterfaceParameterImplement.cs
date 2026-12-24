using Lib;

namespace Cases;

internal static class TupleInterfaceParameterImplement
{
    private sealed class Implementation : ITupleParameter
    {
        public void M((int a, int b) p) => _ = p.a;
    }

    public static void Run()
    {
        ITupleParameter implementation = new Implementation();
        implementation.M((1, 2));
    }
}
