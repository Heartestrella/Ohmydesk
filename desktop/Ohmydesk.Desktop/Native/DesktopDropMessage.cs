using System.Text.Json;

namespace Ohmydesk.Desktop.Native;

internal static class DesktopDropMessage
{
    public static string Build(double x, double y, IReadOnlyList<ShortcutItem> items, string error = "")
    {
        return JsonSerializer.Serialize(new
        {
            type = "ohmydesk.files-dropped",
            x = Math.Round(x, 1),
            y = Math.Round(y, 1),
            error,
            items = items.Select(item => new
            {
                id = item.Id,
                name = item.Name,
                target = item.Target,
                url = item.Url,
                kind = item.Kind,
                source = item.Source,
                icon = item.Icon
            }).ToList()
        });
    }
}