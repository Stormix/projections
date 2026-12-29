namespace GitHubNext.Projections.Extractors.Aspire.Lexing;

/// <summary>The symbols a file's directives read: those the project defines, then each its own <c>#define</c> or <c>#undef</c> sets.</summary>
internal sealed class Symbols
{
    public Symbols()
    {
    }

    public Symbols(IEnumerable<string> defined)
    {
        Defined.UnionWith(defined);
    }

    public SortedSet<string> Defined { get; } = new(GitHubNext.Projections.Extractor.ByteOrder.Instance);

    public SortedSet<string> Undefined { get; } = new(GitHubNext.Projections.Extractor.ByteOrder.Instance);

    public Symbols Clone()
    {
        var copy = new Symbols(Defined);
        copy.Undefined.UnionWith(Undefined);
        return copy;
    }

    private Condition Symbol(string name)
    {
        if (name == "true")
        {
            return Condition.True;
        }
        else if (name == "false")
        {
            return Condition.False;
        }
        else if (Defined.Contains(name))
        {
            return Condition.True;
        }
        else if (Undefined.Contains(name))
        {
            return Condition.False;
        }
        else
        {
            return new Condition.Depends(new Node.Symbol(name));
        }
    }

    /// <summary>A directive's expression (<c>(UsePostgreSQL &amp;&amp; !UseApiOnly)</c>), simplified; unknown when it can't be read.</summary>
    public Condition Evaluate(string expression)
    {
        var tokens = Tokens(expression);
        var parser = new Parser(tokens, this);
        var condition = parser.Or();
        if (condition is not null && parser.At == tokens.Count)
        {
            return condition;
        }

        return new Condition.Depends(new Node.Symbol(expression.Trim()));
    }

    private static List<string> Tokens(string expression)
    {
        var chars = Characters.Of(expression);
        var tokens = new List<string>();
        var index = 0;
        while (index < chars.Length)
        {
            var character = chars[index];
            if (character == '/' && index + 1 < chars.Length && chars[index + 1] == '/')
            {
                break;
            }

            if (Characters.IsWhitespace(character))
            {
                index++;
            }
            else if (Characters.IsAlphanumeric(character) || character == '_')
            {
                var start = index;
                while (index < chars.Length && (Characters.IsAlphanumeric(chars[index]) || chars[index] == '_'))
                {
                    index++;
                }

                tokens.Add(Characters.Text(chars, start, index));
            }
            else
            {
                var pair = Characters.Text(chars, index, Math.Min(index + 2, chars.Length));
                if (pair is "&&" or "||" or "==" or "!=")
                {
                    tokens.Add(pair);
                    index += 2;
                }
                else
                {
                    tokens.Add(Characters.Text(character));
                    index++;
                }
            }
        }

        return tokens;
    }

    private sealed class Parser(List<string> tokens, Symbols symbols)
    {
        public int At { get; private set; }

        private bool Eat(string token)
        {
            var found = At < tokens.Count && tokens[At] == token;
            At += found ? 1 : 0;
            return found;
        }

        public Condition? Or()
        {
            if (And() is not { } first)
            {
                return null;
            }

            var terms = new List<Condition> { first };
            while (Eat("||"))
            {
                if (And() is not { } next)
                {
                    return null;
                }

                terms.Add(next);
            }

            return Condition.Or(terms);
        }

        private Condition? And()
        {
            if (Equality() is not { } first)
            {
                return null;
            }

            var terms = new List<Condition> { first };
            while (Eat("&&"))
            {
                if (Equality() is not { } next)
                {
                    return null;
                }

                terms.Add(next);
            }

            return Condition.And(terms);
        }

        private Condition? Equality()
        {
            if (Unary() is not { } left)
            {
                return null;
            }

            while (true)
            {
                bool equal;
                if (Eat("=="))
                {
                    equal = true;
                }
                else if (Eat("!="))
                {
                    equal = false;
                }
                else
                {
                    return left;
                }

                if (Unary() is not { } right)
                {
                    return null;
                }

                left = Condition.EqualTo(left, right, equal);
            }
        }

        private Condition? Unary()
        {
            if (Eat("!"))
            {
                return Unary()?.Not();
            }

            if (Eat("("))
            {
                var inner = Or();
                return inner is not null && Eat(")") ? inner : null;
            }

            if (At >= tokens.Count)
            {
                return null;
            }

            var token = tokens[At];
            if (Characters.First(token) is not { } first || !(Characters.IsAlphanumeric(first) || first == '_'))
            {
                return null;
            }

            At++;
            return symbols.Symbol(token);
        }
    }
}
