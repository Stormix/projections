using Lib;

namespace Cases;

internal static class TupleEventSubscribe
{
    public static void Run()
    {
        TupleEvent.E += t => _ = t.a;
        TupleEvent.Raise();
    }
}
