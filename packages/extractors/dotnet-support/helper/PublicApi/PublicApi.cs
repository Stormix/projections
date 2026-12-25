using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.CodeAnalysis;
using Projections.Dotnet.Facts;
using static Projections.Dotnet.Program;

namespace Projections.Dotnet;

/// <summary>
/// The public API of one C# project, read from a Roslyn compilation that replays the
/// exact compiler arguments of the project's own successful build. Roslyn is the
/// SDK's (see <see cref="Toolchain.UseRoslyn"/>); this class is the only one that uses it.
/// </summary>
internal static partial class PublicApi
{
    private static bool Exported(ISymbol symbol) =>
        symbol.DeclaredAccessibility is Accessibility.Public or Accessibility.Protected or Accessibility.ProtectedOrInternal;

    /// <summary>
    /// A member the compiler generates for a record (<c>Equals</c>, <c>GetHashCode</c>, <c>ToString</c>,
    /// <c>==</c>, <c>!=</c>, <c>Deconstruct</c>, <c>&lt;Clone&gt;$</c>, <c>PrintMembers</c>,
    /// <c>EqualityContract</c> and the copy constructor): the record declaration implies them, so they
    /// aren't listed as API anyone wrote, but its type's contract names them (<see cref="Generated"/>).
    /// Its implicit parameterless constructor is listed, as a class's is: callers name it. So are the
    /// members it writes by hand.
    /// </summary>
    private static bool RecordGenerated(ISymbol member) =>
        member.ContainingType.IsRecord && member.IsImplicitlyDeclared
        && member is not IMethodSymbol { MethodKind: MethodKind.Constructor, Parameters.Length: 0 };

    /// <summary>A type's member that is API: exported, and a kind of member a caller can name.</summary>
    private static bool Listed(ISymbol member) =>
        Exported(member)
        && member is IPropertySymbol or IFieldSymbol or IEventSymbol
            or IMethodSymbol { MethodKind: MethodKind.Ordinary or MethodKind.Constructor or MethodKind.UserDefinedOperator or MethodKind.Conversion or MethodKind.Destructor };

    /// <summary>
    /// The members the compiler generated for a record, in ID order, each as a declaration would be: its ID, kind,
    /// a label of its name and parameter types (<c>Deconstruct(out int, out string)</c>, without nullable
    /// annotations, which only produce warnings) and its contract. Compatibility judges them as it does declarations,
    /// so a generated member that goes (a positional record's <c>Deconstruct</c>) still breaks its callers, and one
    /// the record now writes by hand, or no longer does, is compared with what it replaced.
    /// </summary>
    private static object[] Generated(INamedTypeSymbol type) =>
        type.GetMembers().Where(member => Listed(member) && RecordGenerated(member))
            .Select(member => (Id: SymbolId(member), Member: member))
            .OrderBy(member => member.Id, StringComparer.Ordinal)
            .Select(member => (object)new Dictionary<string, object?>
            {
                ["id"] = member.Id,
                ["kind"] = member.Member.Kind.ToString().ToLowerInvariant(),
                ["label"] = GeneratedLabel(member.Member),
                ["data"] = new Dictionary<string, object?> { ["contract"] = Contract(member.Member) },
            })
            .ToArray();

    /// <summary>A generated member's name, and a method's parameter types as compatibility compares them.</summary>
    private static string GeneratedLabel(ISymbol member) => member switch
    {
        IMethodSymbol { MethodKind: MethodKind.Constructor } constructor =>
            $"{constructor.ContainingType.Name}({string.Join(", ", constructor.Parameters.Select(GeneratedParameter))})",
        IMethodSymbol method => $"{method.Name}({string.Join(", ", method.Parameters.Select(GeneratedParameter))})",
        _ => member.Name,
    };

    private static string GeneratedParameter(IParameterSymbol parameter) => parameter.RefKind switch
    {
        RefKind.Out => $"out {ContractType(parameter.Type)}",
        RefKind.Ref => $"ref {ContractType(parameter.Type)}",
        RefKind.In => $"in {ContractType(parameter.Type)}",
        _ => ContractType(parameter.Type),
    };

    private static bool ContainsFunctionPointer(ITypeSymbol type)
    {
        while (true)
        {
            switch (type)
            {
                case IArrayTypeSymbol array: type = array.ElementType; break;
                case IPointerTypeSymbol pointer: type = pointer.PointedAtType; break;
                case INamedTypeSymbol named:
                    // A pointer cannot be a generic argument, but an array of pointers can.
                    return named.TypeArguments.Any(ContainsFunctionPointer)
                        || named.ContainingType is { } outer && ContainsFunctionPointer(outer);
                default: return type is IFunctionPointerTypeSymbol;
            }
        }
    }

    // Like documentation IDs, distinguish method parameters from type parameters
    // and number nested types' parameters after their containing types'.
    private static string ParameterId(ITypeParameterSymbol parameter)
    {
        int index = parameter.Ordinal;
        if (parameter.TypeParameterKind == TypeParameterKind.Method)
            return FormattableString.Invariant($"``{index}");
        for (var outer = parameter.ContainingType?.ContainingType; outer != null; outer = outer.ContainingType)
            index += outer.Arity;
        return FormattableString.Invariant($"`{index}");
    }

    private static string PointerId(ITypeSymbol type)
    {
        var format = ContractTypeFormat.AddMiscellaneousOptions(SymbolDisplayMiscellaneousOptions.ExpandValueTuple);
        var parts = type.ToDisplayParts(format);
        var text = string.Concat(parts.Select(part => part.Symbol switch
        {
            ITypeParameterSymbol parameter => ParameterId(parameter),
            IDynamicTypeSymbol => "System.Object",
            INamedTypeSymbol { IsNativeIntegerType: true, SpecialType: SpecialType.System_IntPtr } => "System.IntPtr",
            INamedTypeSymbol { IsNativeIntegerType: true, SpecialType: SpecialType.System_UIntPtr } => "System.UIntPtr",
            _ => part.ToString(),
        }));
        // The order of unmanaged calling convention modifiers is not part of overload identity.
        text = System.Text.RegularExpressions.Regex.Replace(text, @"delegate\* unmanaged\[([^\]]+)\]",
            match =>
            {
                var modifiers = match.Groups[1].Value.Split(',', StringSplitOptions.TrimEntries);
                var names = modifiers.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToArray();
                // A lone built-in convention uses a distinct CLR calling convention.
                // [Cdecl, Cdecl] uses the extensible convention, unlike [Cdecl].
                if (modifiers.Length > 1 && names is ["Cdecl" or "Stdcall" or "Fastcall" or "Thiscall"])
                    return $"delegate* unmanaged[{names[0]}, {names[0]}]";
                return $"delegate* unmanaged[{string.Join(", ", names)}]";
            });
        return Uri.EscapeDataString(text);
    }

    private static string SymbolId(ISymbol symbol)
    {
        var documentationId = symbol.GetDocumentationCommentId()
            ?? throw new InvalidOperationException($"Symbol has no semantic ID: {Code(symbol.ToString()!)}");
        var id = $"api:{symbol.ContainingAssembly.Identity.Name}:{documentationId}";
        // Roslyn leaves a function pointer's slot empty in a documentation ID.
        // Include its position and contract type even for a lone overload, so adding
        // another overload or reordering declarations never renames the first.
        var parameters = symbol switch
        {
            IMethodSymbol method => method.Parameters,
            IPropertySymbol { IsIndexer: true } indexer => indexer.Parameters,
            _ => [],
        };
        foreach (var parameter in parameters)
        {
            if (ContainsFunctionPointer(parameter.Type))
                id += FormattableString.Invariant($"|fp{parameter.Ordinal}:{PointerId(parameter.Type)}");
        }
        if (symbol is IMethodSymbol { MethodKind: MethodKind.Conversion } conversion && ContainsFunctionPointer(conversion.ReturnType))
            id += $"|fpReturn:{PointerId(conversion.ReturnType)}";
        return id;
    }

    /// <summary>
    /// The public API's facts (docs/contracts/facts.md): the assembly (<c>api.assembly</c>), each exported type and member
    /// (<c>api.symbol</c>) with its signature and contract, and where each is declared (<c>source.location</c>), in the
    /// compiler's order (<c>ordinal</c>). The <c>dotnet-public-api</c> extractor draws its extraction from them.
    /// </summary>
    public static JsonObject Collect(string root, ProjectBuild build)
    {
        var compilation = Compile(build);
        var facts = new List<object>();
        var assemblyId = $"api:{compilation.AssemblyName}";
        facts.Add(new ApiAssembly { Id = assemblyId, Name = compilation.AssemblyName! });
        void VisitType(INamedTypeSymbol type, string parent)
        {
            if (!Exported(type)) return;
            var id = SymbolId(type);
            AddSymbol(type, id, "type", parent);
            foreach (var member in type.GetMembers())
            {
                if (member is INamedTypeSymbol nested) { VisitType(nested, id); continue; }
                if (!Listed(member) || RecordGenerated(member)) continue;
                AddSymbol(member, SymbolId(member), member.Kind.ToString().ToLowerInvariant(), id);
            }
        }
        void AddSymbol(ISymbol symbol, string id, string kind, string parent)
        {
            facts.Add(new ApiSymbol
            {
                Id = id,
                Symbol = kind,
                Name = symbol.MetadataName,
                Parent = parent,
                Signature = Signature(symbol),
                Contract = JsonSerializer.SerializeToNode(Contract(symbol))!.AsObject(),
            });
            var ordinal = 0;
            foreach (var location in symbol.Locations.Where(location => location.IsInSource))
            {
                var span = location.GetLineSpan();
                facts.Add(new SourceLocation
                {
                    Of = id,
                    Path = EvidencePath(root, span.Path),
                    Line = span.StartLinePosition.Line + 1,
                    Column = span.StartLinePosition.Character + 1,
                    Ordinal = ordinal++,
                });
            }
        }
        void VisitNamespace(INamespaceSymbol ns)
        {
            foreach (var type in ns.GetTypeMembers()) VisitType(type, assemblyId);
            foreach (var child in ns.GetNamespaceMembers()) VisitNamespace(child);
        }
        VisitNamespace(compilation.Assembly.GlobalNamespace);
        return FactsWriter.Document(facts);
    }

    /// <summary>Repository-relative evidence; generated sources keep their generator-relative path.</summary>
    private static string EvidencePath(string root, string path) =>
        (Path.IsPathRooted(path) ? Path.GetRelativePath(root, path) : path).Replace('\\', '/');
}
