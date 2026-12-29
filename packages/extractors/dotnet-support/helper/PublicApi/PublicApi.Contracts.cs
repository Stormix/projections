using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace Projections.Dotnet;

/// <summary>The api/v0 contract facts of each public symbol.</summary>
internal static partial class PublicApi
{
    /// <summary>Types as compatibility compares them: without nullable reference annotations, which only produce warnings.</summary>
    private static readonly SymbolDisplayFormat ContractTypeFormat = SymbolDisplayFormat.FullyQualifiedFormat
        .WithGlobalNamespaceStyle(SymbolDisplayGlobalNamespaceStyle.Omitted)
        .WithGenericsOptions(SymbolDisplayGenericsOptions.IncludeTypeParameters)
        .WithMiscellaneousOptions(SymbolDisplayMiscellaneousOptions.EscapeKeywordIdentifiers);

    private static string ContractType(ITypeSymbol type) => type.ToDisplayString(ContractTypeFormat);

    private static string RefPrefix(RefKind kind) => kind switch
    {
        RefKind.Ref => "ref ",
        RefKind.RefReadOnly => "ref readonly ",
        _ => "",
    };

    private static string Literal(object? value) =>
        SymbolDisplay.FormatPrimitive(value!, quoteStrings: true, useHexadecimalNumbers: false) ?? "null";

    /// <summary>ApiCompat's IsEffectivelySealed: sealed, static, or a class no one outside the assembly can construct.</summary>
    private static bool EffectivelySealed(INamedTypeSymbol type) =>
        type.IsSealed || type.IsStatic ||
        (type.TypeKind == TypeKind.Class && !type.InstanceConstructors.Any(Exported));

    private static object[] TypeParameters(IEnumerable<ITypeParameterSymbol> parameters) =>
        parameters.Select(parameter => (object)new Dictionary<string, object?>
        {
            ["name"] = parameter.Name,
            ["constraints"] = Constraints(parameter, ContractType),
        }).ToArray();

    /// <summary>
    /// A generic parameter's constraints: its keywords, then its types, each written by <paramref name="write"/>, in
    /// the order of their text, so the contract's constraints and their <see cref="Placed"/> forms line up.
    /// </summary>
    private static List<string> Constraints(ITypeParameterSymbol parameter, Func<ITypeSymbol, string> write)
    {
        var constraints = new List<string>();
        if (parameter.HasUnmanagedTypeConstraint) constraints.Add("unmanaged");
        else if (parameter.HasValueTypeConstraint) constraints.Add("struct");
        if (parameter.HasReferenceTypeConstraint) constraints.Add("class");
        if (parameter.HasNotNullConstraint) constraints.Add("notnull");
        if (parameter.HasConstructorConstraint) constraints.Add("new()");
        constraints.AddRange(InTextOrder(parameter.ConstraintTypes).Select(write));
        return constraints;
    }

    /// <summary>Types in the order of their text, and, where two read the same, of what they name.</summary>
    private static IEnumerable<ITypeSymbol> InTextOrder(IEnumerable<ITypeSymbol> types) =>
        types.Select(type => (type, text: ContractType(type), named: type.ToDisplayString(SymbolDisplayFormat.FullyQualifiedFormat)))
            .OrderBy(item => item.text, StringComparer.Ordinal)
            .ThenBy(item => item.named, StringComparer.Ordinal)
            .Select(item => item.type);

    /// <summary>A type where values flow, as api/v0 writes it: its text.</summary>
    private static Dictionary<string, object?> TypeRef(string text) => new() { ["text"] = text };

    /// <summary>
    /// A type's text as <see cref="ContractType"/> writes it, with each generic parameter it names written as its
    /// place instead of its name: <c>`depth.position</c>, where depth 0 is the generic parameters of
    /// <paramref name="scope"/> itself (a member's or a type's own), and each further one a type around it: 1 a
    /// member's declaring type, or a nested type's containing type. The text alone can't tell a generic parameter from
    /// a type of the same name: <c>global::Item</c> is written <c>Item</c> too.
    /// </summary>
    private static string Placed(ITypeSymbol type, ISymbol scope) =>
        string.Concat(type.ToDisplayParts(ContractTypeFormat).Select(part =>
            part is { Kind: SymbolDisplayPartKind.TypeParameterName, Symbol: ITypeParameterSymbol parameter }
                ? $"`{Depth(parameter, scope)}.{parameter.Ordinal}"
                : part.ToString()));

    /// <summary>How far out from <paramref name="scope"/> the declaration of <paramref name="parameter"/> is.</summary>
    private static int Depth(ITypeParameterSymbol parameter, ISymbol scope)
    {
        if (parameter.TypeParameterKind == TypeParameterKind.Method) return 0;
        var depth = scope is INamedTypeSymbol ? 0 : 1;
        for (var type = scope as INamedTypeSymbol ?? scope.ContainingType;
             type is not null && !SymbolEqualityComparer.Default.Equals(type.OriginalDefinition, parameter.DeclaringType?.OriginalDefinition);
             type = type.ContainingType)
            depth++;
        return depth;
    }

    /// <summary>Whether a member or type can name a generic parameter: its own, or a containing type's.</summary>
    private static bool InGenericScope(ISymbol symbol)
    {
        if (symbol is IMethodSymbol { TypeParameters.Length: > 0 }) return true;
        for (var type = symbol as INamedTypeSymbol ?? symbol.ContainingType; type is not null; type = type.ContainingType)
            if (type.TypeParameters.Length > 0) return true;
        return false;
    }

    /// <summary>
    /// The native <c>placed</c> fact of a member or type that can name a generic parameter, each type in it as
    /// <see cref="Placed"/> writes it, so compatibility compares what each name binds to: a member's <c>type</c>, what
    /// it <c>returns</c> and its <c>parameters</c>' types; a type's <c>supertypes</c>, in the contract's order; and the
    /// <c>constraints</c> of each of their generic parameters, by position, each in the contract's order. Null for
    /// another declaration, which names none.
    /// </summary>
    private static Dictionary<string, object?>? PlacedTypes(ISymbol symbol)
    {
        if (!InGenericScope(symbol)) return null;
        string[] PlacedParameters(IEnumerable<IParameterSymbol> parameters) => parameters.Select(item => Placed(item.Type, symbol)).ToArray();
        var placed = new Dictionary<string, object?>();
        switch (symbol)
        {
            case INamedTypeSymbol type:
                Put(placed, "supertypes", Supertypes(type).Select(item => Placed(item.Type, symbol)).ToArray());
                PutConstraints(placed, type.TypeParameters, symbol);
                break;
            case IMethodSymbol method:
                placed["returns"] = RefPrefix(method.RefKind) + Placed(method.ReturnType, symbol);
                Put(placed, "parameters", PlacedParameters(method.Parameters));
                PutConstraints(placed, method.TypeParameters, symbol);
                break;
            case IPropertySymbol property:
                placed["type"] = RefPrefix(property.RefKind) + Placed(property.Type, symbol);
                Put(placed, "parameters", PlacedParameters(property.Parameters));
                break;
            case IFieldSymbol field:
                placed["type"] = Placed(field.Type, symbol);
                break;
            case IEventSymbol @event:
                placed["type"] = Placed(@event.Type, symbol);
                break;
        }
        return placed;
    }

    /// <summary>
    /// Sets <c>constraints</c> to each generic parameter's, placed, when any has one: a keyword too, since a
    /// generic parameter can be named <c>notnull</c> or <c>unmanaged</c>, and only its place tells the two apart.
    /// </summary>
    private static void PutConstraints(Dictionary<string, object?> placed, IEnumerable<ITypeParameterSymbol> parameters, ISymbol scope)
    {
        var constraints = parameters.Select(parameter => Constraints(parameter, type => Placed(type, scope))).ToArray();
        if (constraints.Any(list => list.Count > 0)) placed["constraints"] = constraints;
    }

    /// <summary>
    /// The types a type derives from, as its contract lists them: a class's every ancestor class (<c>extends</c>,
    /// nearest first, without <c>System.Object</c>), then every exported interface it implements, in text order.
    /// </summary>
    private static IEnumerable<(string Relation, INamedTypeSymbol Type)> Supertypes(INamedTypeSymbol type)
    {
        if (type.TypeKind == TypeKind.Class)
            for (var baseType = type.BaseType; baseType is { SpecialType: not SpecialType.System_Object }; baseType = baseType.BaseType)
                yield return ("extends", baseType);
        foreach (var item in InTextOrder(type.AllInterfaces.Where(Exported)))
            yield return ("implements", (INamedTypeSymbol)item);
    }

    /// <summary>Who can use a symbol: public, or protected (protected internal too: only its assembly adds to that).</summary>
    private static string Visibility(Accessibility accessibility) => accessibility == Accessibility.Public ? "public" : "protected";

    /// <summary>Sets a fact unless it is false, absent or empty, which mean the same.</summary>
    private static void Put(Dictionary<string, object?> facts, string key, object? value)
    {
        if (value is null or false || value is System.Collections.ICollection { Count: 0 }) return;
        facts[key] = value;
    }

    private static string[] AttributesOf(IEnumerable<AttributeData> attributes) =>
        attributes.Select(attribute => attribute.ToString()!).Order(StringComparer.Ordinal).ToArray();

    private static object[] Parameters(IEnumerable<IParameterSymbol> parameters) =>
        parameters.Select(parameter =>
        {
            var fact = new Dictionary<string, object?>
            {
                ["name"] = parameter.Name,
                ["type"] = TypeRef(ContractType(parameter.Type)),
                ["optional"] = parameter.IsOptional,
                ["variadic"] = parameter.IsParams,
            };
            if (parameter.HasExplicitDefaultValue) fact["default"] = Literal(parameter.ExplicitDefaultValue);
            fact["passing"] = parameter.RefKind switch
            {
                RefKind.None => "value",
                RefKind.Ref => "ref",
                RefKind.Out => "out",
                RefKind.In => "in",
                _ => "ref readonly",
            };
            Put(fact, "attributes", AttributesOf(parameter.GetAttributes()));
            return (object)fact;
        }).ToArray();

    /// <summary>
    /// The native <c>scoped</c> fact: the names of the parameters declared <c>scoped</c>, which Roslyn's signature
    /// writes too. An <c>out</c> parameter is <c>scoped</c> without saying so, so it's left out, as the signature
    /// leaves it out.
    /// </summary>
    private static string[] Scoped(IEnumerable<IParameterSymbol> parameters) =>
        parameters.Where(parameter => parameter.ScopedKind != ScopedKind.None && parameter.RefKind != RefKind.Out)
            .Select(parameter => parameter.Name)
            .ToArray();

    /// <summary>
    /// The api/v0 contract facts ApiCompat's rules inspect, read from Roslyn: accessibility,
    /// modifiers, the whole base-type chain, implemented interfaces, member types, parameters,
    /// accessors, constraints, constant values and attributes, in the language-neutral terms of
    /// <c>packages/schemas/src/domains.ts</c>. The <c>virtual</c>, <c>override</c> and <c>sealed</c>
    /// modifiers, and the parameters declared <c>scoped</c>, are in <c>native</c>. See docs/models/api-compatibility.md.
    /// </summary>
    private static Dictionary<string, object?> Contract(ISymbol symbol)
    {
        var contract = new Dictionary<string, object?>();
        var native = new Dictionary<string, object?>();
        if (symbol is INamedTypeSymbol type)
        {
            var term = type.TypeKind == TypeKind.Delegate ? "delegate"
                : type.IsRecord ? (type.IsValueType ? "record struct" : "record class")
                : type.TypeKind.ToString().ToLowerInvariant();
            contract["declaration"] = type.TypeKind switch
            {
                TypeKind.Class => "class",
                TypeKind.Struct => "struct",
                TypeKind.Interface => "interface",
                TypeKind.Enum => "enum",
                _ => "type",
            };
            contract["term"] = term;
            contract["visibility"] = Visibility(type.DeclaredAccessibility);
            Put(contract, "static", type.IsStatic);
            Put(contract, "abstract", type.IsAbstract && type.TypeKind != TypeKind.Interface);
            Put(contract, "sealed", EffectivelySealed(type));
            Put(contract, "underlying", type.EnumUnderlyingType is { } underlying ? ContractType(underlying) : null);
            Put(contract, "attributes", AttributesOf(type.GetAttributes()));
            Put(contract, "typeParameters", TypeParameters(type.TypeParameters));
            Put(contract, "supertypes", Supertypes(type)
                .Select(item => (object)new Dictionary<string, object?> { ["relation"] = item.Relation, ["type"] = ContractType(item.Type) })
                .ToList());
            Put(native, "sealed", type.IsSealed);
            if (term == "struct" && type.IsRefLikeType) native["refLike"] = true;
            Put(native, "generated", Generated(type));
            Put(native, "placed", PlacedTypes(type));
            Put(contract, "native", native);
            return contract;
        }
        var (declaration, kind) = symbol switch
        {
            IMethodSymbol { MethodKind: MethodKind.Constructor } => ("constructor", "constructor"),
            IMethodSymbol => ("method", "method"),
            IPropertySymbol => ("property", "property"),
            IEventSymbol => ("event", "event"),
            IFieldSymbol { ContainingType.TypeKind: TypeKind.Enum } => ("variant", "enum member"),
            IFieldSymbol { HasConstantValue: true } => ("constant", "const"),
            _ => ("field", "field"),
        };
        contract["declaration"] = declaration;
        contract["term"] = kind;
        contract["visibility"] = Visibility(symbol.DeclaredAccessibility);
        Put(contract, "static", symbol.IsStatic);
        Put(contract, "abstract", symbol.IsAbstract);
        Put(contract, "attributes", AttributesOf(symbol.GetAttributes()));
        switch (symbol)
        {
            case IMethodSymbol method:
                var signature = new Dictionary<string, object?>
                {
                    ["parameters"] = Parameters(method.Parameters),
                    ["returns"] = TypeRef(RefPrefix(method.RefKind) + ContractType(method.ReturnType)),
                };
                Put(signature, "returnAttributes", AttributesOf(method.GetReturnTypeAttributes()));
                Put(signature, "typeParameters", TypeParameters(method.TypeParameters));
                contract["signatures"] = new object[] { signature };
                Put(native, "scoped", Scoped(method.Parameters));
                break;
            case IPropertySymbol property:
                var propertyType = TypeRef(RefPrefix(property.RefKind) + ContractType(property.Type));
                contract["type"] = propertyType;
                Put(contract, "required", property.IsRequired);
                if (property.Parameters.Length > 0)
                    contract["signatures"] = new object[] { new Dictionary<string, object?> { ["parameters"] = Parameters(property.Parameters), ["returns"] = propertyType } };
                Put(native, "scoped", Scoped(property.Parameters));
                var access = new Dictionary<string, object?>();
                if (property.GetMethod is { } getter && Exported(getter)) access["read"] = Visibility(getter.DeclaredAccessibility);
                if (property.SetMethod is { } setter && Exported(setter)) access[setter.IsInitOnly ? "init" : "write"] = Visibility(setter.DeclaredAccessibility);
                contract["access"] = access;
                break;
            case IFieldSymbol field:
                contract["type"] = TypeRef(ContractType(field.Type));
                if (field.RefKind is RefKind.Ref or RefKind.RefReadOnly)
                    native["fieldRefKind"] = field.RefKind == RefKind.Ref ? "ref" : "ref readonly";
                Put(contract, "readonly", field.IsReadOnly);
                Put(contract, "required", field.IsRequired);
                if (field.HasConstantValue) contract["value"] = Literal(field.ConstantValue);
                break;
            case IEventSymbol @event:
                contract["type"] = TypeRef(ContractType(@event.Type));
                break;
        }
        Put(native, "virtual", symbol.IsVirtual);
        Put(native, "override", symbol.IsOverride);
        Put(native, "sealed", symbol.IsSealed);
        Put(native, "placed", PlacedTypes(symbol));
        Put(contract, "native", native);
        return contract;
    }
}
