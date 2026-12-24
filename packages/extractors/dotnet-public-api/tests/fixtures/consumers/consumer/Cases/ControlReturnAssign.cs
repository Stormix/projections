using Lib;

namespace Cases;

internal static class ControlReturnAssign
{
    public static void Run()
    {
        int value = ControlReturn.M();
        _ = value;
    }
}
