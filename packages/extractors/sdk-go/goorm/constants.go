package goorm

// Sizes, limits and fixed names the library reads Go source and draws its extraction by.

const (
	// hexDigits is how many hexadecimal digits a `\x` escape takes.
	hexDigits = 2
	// shortUnicodeDigits is how many a `\u` escape takes.
	shortUnicodeDigits = 4
	// longUnicodeDigits is how many a `\U` escape takes.
	longUnicodeDigits = 8
	// octalDigits is the most octal digits a `\NNN` escape takes.
	octalDigits = 3
	// surrogateFirst and surrogateLast bound the UTF-16 surrogates, which are no characters of their own.
	surrogateFirst = 0xD800
	surrogateLast  = 0xDFFF
	// maxSourceBytes is the largest Go source read, as every SDK reads a source: 32 MiB.
	maxSourceBytes = 32 * 1024 * 1024
	// maxNameLength is the longest prefix or suffix a naming convention may give, in characters, as the conventions'
	// schema counts them.
	maxNameLength = 128
)
