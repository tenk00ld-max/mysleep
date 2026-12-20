namespace MySleep.Core;

/// <summary>
/// Ce que la personne devant le PC autorise pendant une session : elle peut couper la souris ou le clavier
/// de la personne à distance à tout moment (elle ne voit plus que l'écran), puis les rendre.
/// Remis à « tout autorisé » au début de chaque session.
/// </summary>
public sealed class HostControls
{
    private volatile bool _mouse = true, _keyboard = true;

    public bool Mouse { get => _mouse; set { if (_mouse == value) return; _mouse = value; Changed?.Invoke(); } }
    public bool Keyboard { get => _keyboard; set { if (_keyboard == value) return; _keyboard = value; Changed?.Invoke(); } }

    /// <summary>Manette : pas transmise pour l'instant (il faudrait un pilote de manette virtuelle sur le PC).</summary>
    public bool GamepadSupported => false;

    public event Action? Changed;

    public void Reset()
    {
        var changed = !_mouse || !_keyboard;
        _mouse = true;
        _keyboard = true;
        if (changed) Changed?.Invoke();
    }
}
