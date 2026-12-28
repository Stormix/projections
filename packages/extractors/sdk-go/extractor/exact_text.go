package extractor

import (
	"encoding/json"
	"math"
	"math/big"
	"regexp"
	"strconv"
	"strings"
)

// The canonical text of an exact number ("Exact numbers" in the extractions contract), which exact.go writes.

// safeInteger is the largest integer JavaScript holds exactly, Number.MAX_SAFE_INTEGER, as the Engine checks numbers
// against it.
const safeInteger = 1<<53 - 1

var (
	safeBig        = big.NewInt(safeInteger)
	integerPattern = regexp.MustCompile(`^-?[0-9]+$`)
	// canonicalInteger is an integer's text as an exact number writes it.
	canonicalInteger = regexp.MustCompile(`^-?(0|[1-9][0-9]*)$`)
	// jsonNumber is a number's text as JSON writes it.
	jsonNumber = regexp.MustCompile(`^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$`)
	// exponentPattern is a double's text as an exact number writes it.
	exponentPattern = regexp.MustCompile(`^-?[1-9](\.[0-9]*[1-9])?e[+-](0|[1-9][0-9]*)$`)
)

// exactInteger is the canonical text of an integer past the safe range, or "" for one within it.
func exactInteger(integer *big.Int) string {
	if new(big.Int).Abs(integer).Cmp(safeBig) <= 0 {
		return ""
	}
	return integer.String()
}

// exactFloat is the canonical text of an integer-valued float past the safe range, in exponent form as ECMAScript's
// toExponential() writes it (1e+308, 9.223372036854776e+18), so it never shares a text with an integer; "" for any
// other float.
func exactFloat(float float64) string {
	if math.IsInf(float, 0) || math.IsNaN(float) || float != math.Trunc(float) || math.Abs(float) <= safeInteger {
		return ""
	}
	return strconv.FormatFloat(float, 'e', -1, 64)
}

// exactNumberText is the canonical text of a json.Number past the safe range, read by its grammar: digits are an
// integer's, anything else a float's, written from the float64 it parses to however it was spelled
// (9.2233720368547758e+18 as 9.223372036854776e+18), or, past float64's range, its own digits in exponent form (1E400
// as 1e+400); "" for one within the safe range, or text that isn't a JSON number.
func exactNumberText(number json.Number) string {
	text := string(number)
	// Not a JSON number (07, 0x1p+60): left for encoding/json to reject, as it did before.
	if !jsonNumber.MatchString(text) {
		return ""
	}
	if integerPattern.MatchString(text) {
		integer, ok := new(big.Int).SetString(text, 10)
		if !ok {
			return ""
		}
		return exactInteger(integer)
	}
	float, err := strconv.ParseFloat(text, 64)
	if err != nil && math.IsInf(float, 0) {
		return exponentForm(text)
	}
	if err != nil {
		return ""
	}
	return exactFloat(float)
}

// exponentForm is a JSON number's text in exponent form as ECMAScript's toExponential() writes a double: its
// significant digits, one before the point, and a signed exponent (10E399 as 1e+400); "" for zero or an exponent no int
// holds.
func exponentForm(text string) string {
	sign, unsigned := "", text
	if rest, negative := strings.CutPrefix(text, "-"); negative {
		sign, unsigned = "-", rest
	}
	mantissa, power := unsigned, 0
	if at := strings.IndexAny(unsigned, "eE"); at >= 0 {
		exponent, err := strconv.Atoi(unsigned[at+1:])
		if err != nil {
			return ""
		}
		mantissa, power = unsigned[:at], exponent
	}
	whole, fraction, _ := strings.Cut(mantissa, ".")
	digits := whole + fraction
	significant := strings.TrimLeft(digits, "0")
	if significant == "" {
		return ""
	}
	power += len(whole) - 1 - (len(digits) - len(significant))
	significant = strings.TrimRight(significant, "0")
	written := significant[:1]
	if len(significant) > 1 {
		written += "." + significant[1:]
	}
	if power >= 0 {
		return sign + written + "e+" + strconv.Itoa(power)
	}
	return sign + written + "e" + strconv.Itoa(power)
}
