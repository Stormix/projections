// Runs every caller (each static class in the Cases namespace, with a Run method) and prints a line for each:
// its name and `pass`, or the exception that stopped it, such as a member missing from the library it runs with.
using System.Reflection;

Type[] types;
try
{
    types = typeof(Program).Assembly.GetTypes();
}
catch (ReflectionTypeLoadException partial)
{
    // A class deriving from a library type that no longer loads; its caller reports why.
    types = [.. partial.Types.OfType<Type>()];
}
foreach (var caller in types.Where(t => t is { Namespace: "Cases", IsAbstract: true, IsSealed: true, DeclaringType: null }).OrderBy(t => t.Name, StringComparer.Ordinal))
{
    string outcome;
    try
    {
        caller.GetMethod("Run")!.Invoke(null, null);
        outcome = "pass";
    }
    catch (TargetInvocationException failure)
    {
        outcome = failure.InnerException!.GetType().FullName!;
    }
    Console.WriteLine($"{caller.Name} {outcome}");
}

namespace Harness
{
    /// <summary>A call that infers <c>T</c> from <c>f</c>, as a lambda's parameter type, the way generic code meets a method group.</summary>
    internal static class Infer
    {
        public static void Use<T>(Action<T> f, Func<T, int> g) => f(default!);
    }
}
