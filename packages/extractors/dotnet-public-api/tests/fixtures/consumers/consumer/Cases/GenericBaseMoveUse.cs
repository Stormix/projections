using Lib;

namespace Cases;

internal static class GenericBaseMoveUse
{
    public static void Run()
    {
        object instance = new GenericBaseMove<string, int>();
        _ = (List<string>)instance;
        List<string> list = new GenericBaseMove<string, int>();
        _ = list;
    }
}
