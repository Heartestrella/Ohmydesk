using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Media;

namespace Ohmydesk.Settings.Ui;

/// <summary>
/// 高密度设置行工厂。一行 = 图标 + 标题 + 一句话简述 + 右侧控件，
/// 全部行共用同一套尺寸与分隔线，保证页面密度和扫读速度。
/// </summary>
internal static class Rows
{
    public static Border Row(string title, string desc, FrameworkElement? control, string? glyph = null)
    {
        var grid = new Grid { ColumnSpacing = 12 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        if (glyph is not null)
        {
            var icon = new FontIcon
            {
                Glyph = glyph,
                FontSize = 15,
                Opacity = 0.75,
                VerticalAlignment = VerticalAlignment.Center
            };
            grid.Children.Add(icon);
        }

        var text = new StackPanel
        {
            VerticalAlignment = VerticalAlignment.Center,
            Spacing = 1,
            Margin = glyph is null ? new Thickness(27, 0, 0, 0) : new Thickness(0)
        };
        text.Children.Add(new TextBlock
        {
            Text = title,
            FontSize = 13,
            TextTrimming = TextTrimming.CharacterEllipsis
        });
        if (!string.IsNullOrWhiteSpace(desc))
        {
            text.Children.Add(new TextBlock
            {
                Text = desc,
                FontSize = 11,
                Opacity = 0.6,
                TextTrimming = TextTrimming.CharacterEllipsis
            });
        }
        Grid.SetColumn(text, 1);
        grid.Children.Add(text);

        if (control is not null)
        {
            control.VerticalAlignment = VerticalAlignment.Center;
            control.HorizontalAlignment = HorizontalAlignment.Right;
            Grid.SetColumn(control, 2);
            grid.Children.Add(control);
        }

        return new Border
        {
            Child = grid,
            Padding = new Thickness(2, 7, 2, 7),
            MinHeight = 44,
            BorderThickness = new Thickness(0, 0, 0, 1),
            BorderBrush = (Brush)Application.Current.Resources["DividerStrokeColorDefaultBrush"]
        };
    }

    public static TextBlock Header(string text) => new()
    {
        Text = text,
        FontSize = 12,
        FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
        Opacity = 0.65,
        Margin = new Thickness(2, 14, 0, 4)
    };

    public static TextBlock Muted(string text) => new()
    {
        Text = text,
        FontSize = 12,
        Opacity = 0.6,
        TextWrapping = TextWrapping.Wrap,
        Margin = new Thickness(2, 6, 2, 6)
    };

    // ---- 紧凑控件 ----

    public static ToggleSwitch Toggle(bool value, Action<bool> changed)
    {
        var toggle = new ToggleSwitch
        {
            IsOn = value,
            OnContent = null,
            OffContent = null,
            MinWidth = 0,
            Width = 44,
            Margin = new Thickness(0)
        };
        toggle.Toggled += (_, _) => changed(toggle.IsOn);
        return toggle;
    }

    public static ComboBox Combo((string Tag, string Label)[] options, string selected, Action<string> changed, double width = 132)
    {
        var box = new ComboBox
        {
            Width = width,
            MinWidth = 0,
            FontSize = 12,
            Padding = new Thickness(8, 4, 8, 4)
        };
        foreach (var option in options)
            box.Items.Add(new ComboBoxItem { Content = option.Label, Tag = option.Tag, FontSize = 12 });
        SelectTag(box, selected);
        box.SelectionChanged += (_, _) => changed(SelectedTag(box, selected));
        return box;
    }

    public static StackPanel Slider(double value, double min, double max, Func<double, string> format, Action<double> changed, double width = 170)
    {
        var label = new TextBlock
        {
            Text = format(value),
            FontSize = 12,
            Width = 52,
            TextAlignment = TextAlignment.Right,
            VerticalAlignment = VerticalAlignment.Center
        };
        var slider = new Slider
        {
            Value = value,
            Minimum = min,
            Maximum = max,
            StepFrequency = 1,
            Width = width,
            MinWidth = 0,
            IsThumbToolTipEnabled = false,
            VerticalAlignment = VerticalAlignment.Center
        };
        slider.ValueChanged += (_, e) =>
        {
            label.Text = format(e.NewValue);
            changed(e.NewValue);
        };
        var panel = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        panel.Children.Add(slider);
        panel.Children.Add(label);
        return panel;
    }

    public static NumberBox Number(double value, double min, double max, Action<double> changed, double width = 104)
    {
        var box = new NumberBox
        {
            Value = value,
            Minimum = min,
            Maximum = max,
            Width = width,
            FontSize = 12,
            SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Compact,
            ValidationMode = NumberBoxValidationMode.InvalidInputOverwritten
        };
        box.ValueChanged += (_, e) =>
        {
            if (!double.IsNaN(e.NewValue)) changed(e.NewValue);
        };
        return box;
    }

    public static TextBox Text(string value, string placeholder, Action<string> changed, double width = 220)
    {
        var box = new TextBox
        {
            Text = value,
            PlaceholderText = placeholder,
            Width = width,
            FontSize = 12,
            Padding = new Thickness(8, 5, 8, 5),
            MinHeight = 0
        };
        box.TextChanged += (_, _) => changed(box.Text);
        return box;
    }

    public static Button IconButton(string glyph, string tooltip, Action click, bool enabled = true)
    {
        var button = new Button
        {
            Content = new FontIcon { Glyph = glyph, FontSize = 13 },
            IsEnabled = enabled,
            Width = 30,
            Height = 30,
            Padding = new Thickness(0),
            CornerRadius = new CornerRadius(4),
            Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent),
            BorderThickness = new Thickness(0)
        };
        ToolTipService.SetToolTip(button, tooltip);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(button, tooltip);
        button.Click += (_, _) => click();
        return button;
    }

    public static Button ActionButton(string text, Action click, bool accent = false)
    {
        var button = new Button
        {
            Content = text,
            FontSize = 12,
            Padding = new Thickness(10, 4, 10, 4),
            CornerRadius = new CornerRadius(4)
        };
        if (accent)
            button.Style = (Style)Application.Current.Resources["AccentButtonStyle"];
        button.Click += (_, _) => click();
        return button;
    }

    public static StackPanel Buttons(params UIElement[] items)
    {
        var panel = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
        foreach (var item in items) panel.Children.Add(item);
        return panel;
    }

    public static string SelectedTag(ComboBox box, string fallback)
        => box.SelectedItem is ComboBoxItem item ? item.Tag?.ToString() ?? fallback : fallback;

    public static void SelectTag(ComboBox box, string tag)
    {
        for (var i = 0; i < box.Items.Count; i++)
        {
            if (box.Items[i] is ComboBoxItem item &&
                string.Equals(item.Tag?.ToString(), tag, StringComparison.OrdinalIgnoreCase))
            {
                box.SelectedIndex = i;
                return;
            }
        }
        if (box.Items.Count > 0) box.SelectedIndex = 0;
    }
}
