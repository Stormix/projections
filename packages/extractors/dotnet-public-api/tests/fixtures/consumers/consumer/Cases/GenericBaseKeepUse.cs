using Lib;

namespace Cases;

internal static class GenericBaseKeepUse
{
    public static void Run()
    {
        object instance = new GenericBaseKeep<string>();
        _ = (List<string>)instance;
        List<string> list = new GenericBaseKeep<string>();
        _ = list;
    }
}
