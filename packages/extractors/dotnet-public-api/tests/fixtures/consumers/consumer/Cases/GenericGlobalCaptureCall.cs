using Lib;

namespace Cases;

internal static class GenericGlobalCaptureCall
{
    public static void Run()
    {
        global::Item value = new GenericGlobalCapture<int>().Get();
        _ = value;
    }
}
