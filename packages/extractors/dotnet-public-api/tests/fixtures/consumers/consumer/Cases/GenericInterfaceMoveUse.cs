using Lib;

namespace Cases;

internal static class GenericInterfaceMoveUse
{
    public static void Run()
    {
        object instance = new GenericInterfaceMove<string, int>();
        _ = (IGenericMarker<string>)instance;
        IGenericMarker<string> marker = new GenericInterfaceMove<string, int>();
        _ = marker;
    }
}
