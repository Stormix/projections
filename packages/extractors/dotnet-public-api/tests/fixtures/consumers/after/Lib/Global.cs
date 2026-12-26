// A type in the global namespace, the same in A and B. Roslyn's type text writes it `Item`, without `global::`,
// the same text as a generic parameter named Item (see GenericGlobalRename and GenericGlobalCapture in Lib.cs).
public class Item { }
