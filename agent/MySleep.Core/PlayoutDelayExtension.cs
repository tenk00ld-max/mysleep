using SIPSorcery.Net;

namespace MySleep.Core;

/// <summary>
/// Extension RTP « playout-delay » avec un délai minimal et maximal de 0 : demande à Chrome d'afficher chaque
/// image dès qu'elle est décodée, sans la retenir dans son tampon de lecture (mode « faible latence »
/// utilisé par les services de jeu en streaming). Sans elle, Chrome garde 50 à 100 ms de marge dès que la
/// taille des images varie ou qu'un paquet est renvoyé.
/// Format : 12 bits de délai minimal + 12 bits de délai maximal, en unités de 10 ms.
/// </summary>
public sealed class PlayoutDelayExtension : RTPHeaderExtension
{
    public const string Uri0 = "http://www.webrtc.org/experiments/rtp-hdrext/playout-delay";

    public PlayoutDelayExtension(int id) : base(id, Uri0, 3, RTPHeaderExtensionType.OneByte, SDPMediaTypesEnum.video) { }

    public override void Set(object obj) { }

    public override byte[] Marshal() => [(byte)((Id << 4) | (ExtensionSize - 1)), 0, 0, 0];

    public override object Unmarshal(RTPHeader header, byte[] data) => 0;
}
