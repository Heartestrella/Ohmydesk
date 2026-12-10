using System.Text;

namespace Ohmydesk.Settings.Services;

/// <summary>
/// 界面展示文案统一使用半角标点。用户自己填写的名称和 JSON 数据不做改写，
/// 只清洗从配置或插件目录读出来、直接显示在界面上的说明文字。
/// </summary>
internal static class UiText
{
    private static readonly Dictionary<char, string> Map = new()
    {
        ['。'] = " ",
        ['，'] = " ",
        ['、'] = " ",
        ['；'] = " ",
        ['：'] = " ",
        ['！'] = "!",
        ['？'] = "?",
        ['（'] = "(",
        ['）'] = ")",
        ['【'] = "[",
        ['】'] = "]",
        ['《'] = "\"",
        ['》'] = "\"",
        ['“'] = "\"",
        ['”'] = "\"",
        ['‘'] = "'",
        ['’'] = "'",
        ['…'] = "...",
        ['—'] = "-",
        ['～'] = "~",
        ['·'] = " "
    };

    public static string Clean(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return "";

        var builder = new StringBuilder(text.Length);
        var lastWasSpace = false;
        foreach (var ch in text)
        {
            var value = Map.TryGetValue(ch, out var replacement)
                ? replacement
                : ch.ToString();

            foreach (var part in value)
            {
                if (char.IsWhiteSpace(part))
                {
                    if (lastWasSpace) continue;
                    builder.Append(' ');
                    lastWasSpace = true;
                }
                else
                {
                    builder.Append(part);
                    lastWasSpace = false;
                }
            }
        }

        return builder.ToString().Trim();
    }
}
