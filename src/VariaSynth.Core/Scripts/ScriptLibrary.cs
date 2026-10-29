namespace VariaSynth.Core.Scripts;

/// <summary>One block of a script. <see cref="Cue"/> is a delivery hint shown to the reader, not read aloud.</summary>
public sealed record ScriptParagraph(string Text, string? Cue = null);

public sealed record VoiceScript
{
    public string Id { get; init; } = "";

    public string Title { get; init; } = "";

    public string Description { get; init; } = "";

    /// <summary>"Quick", "Standard" or "Extended".</summary>
    public string Length { get; init; } = "";

    public IReadOnlyList<ScriptParagraph> Paragraphs { get; init; } = [];

    public IReadOnlyList<string> Tips { get; init; } = [];

    public int WordCount => Paragraphs.Sum(p => CountWords(p.Text));

    /// <summary>Reading time at a typical 150 words per minute.</summary>
    public int EstimatedSeconds => (int)Math.Round(WordCount / 150.0 * 60);

    internal static int CountWords(string text) =>
        text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).Count(w => w.Any(char.IsLetterOrDigit));
}

/// <summary>
/// Preset reading scripts. All passages are original and written to cover every English phoneme,
/// a range of sentence melodies (statements, questions, exclamations) and numbers.
/// </summary>
public sealed class ScriptLibrary
{
    private static readonly string[] CommonTips =
    [
        "Record in a quiet room with soft furnishings; turn off fans and notifications.",
        "Keep the microphone a hand's width from your mouth and slightly off to the side.",
        "Read naturally, as if talking to a friend. Mistakes are fine: just pause and re-read the sentence.",
    ];

    public IReadOnlyList<VoiceScript> All { get; } =
    [
        new()
        {
            Id = "quick-hello",
            Title = "Quick Hello",
            Length = "Quick",
            Description = "A short, friendly passage that covers the basics. Good for trying things out.",
            Tips = CommonTips,
            Paragraphs =
            [
                new("Hello! This is my voice, recorded for a quick sample. I'm reading at a natural, steady pace, the way I would talk to a friend across the table."),
                new("The quick brown fox jumps over the lazy dog, while a curious cat watches from the warm windowsill. Do you think the weather will change by Thursday?"),
                new("I hope so, because I'd love to walk through the park, measure the old oak trees, and enjoy a cup of hot chocolate."),
                new("Numbers matter too: one, two, three, four, five, six, seven, eight, nine, ten. Thank you for listening!"),
            ],
        },
        new()
        {
            Id = "valley-village",
            Title = "The Valley Village",
            Length = "Standard",
            Description = "A phonetically balanced story with dialogue. The recommended script for building a voice.",
            Tips = CommonTips,
            Paragraphs =
            [
                new("Every voice is a little different, and this passage helps capture yours. Please read it clearly, as if you were explaining something interesting to a good friend."),
                new("Beneath the bright yellow sun, a young shepherd named Joseph guided his sheep along the edge of a quiet valley. The thick fog had finally lifted, and the jagged mountains looked sharp against the blue sky. He paused beside a cool stream, took a deep breath, and wondered whether the village would choose him to judge the harvest fair."),
                new("In the village, the bakery buzzed with the usual measure of excitement. Fresh bread, warm cookies, and boxes of ripe oranges crowded the wooden counter. \"Who ordered the chocolate cake?\" asked the baker, waving a spoon. Nobody answered at first. Then a small boy in a red hat raised his hand and shouted, \"That was me!\""),
                new("Later that evening, thunder rumbled over the hills. Rain poured onto the rooftops, and the whole town gathered by the fire to share stories. Some were funny, some were strange, and one was so mysterious that nobody could sleep."),
                new("Thank you for reading. Your recording will help shape a voice that sounds just like you."),
            ],
        },
        new()
        {
            Id = "expressive-range",
            Title = "Expressive Range",
            Length = "Standard",
            Description = "Short lines with different emotions, so the voice learns your full range. Read the line, not the label.",
            Tips = [.. CommonTips, "Each line has a mood label. Act it out, but don't read the label aloud."],
            Paragraphs =
            [
                new("Let's explore the range of my voice, one feeling at a time."),
                new("The lake is perfectly still this morning, and the air smells like pine.", "Calm"),
                new("We did it! I can't believe we actually won the championship!", "Excited"),
                new("Wait, what's inside that old wooden box under the stairs?", "Curious"),
                new("Before we begin, please listen carefully to these instructions.", "Serious"),
                new("It's so good to see you again. Come in, sit down, and make yourself at home.", "Warm"),
                new("Oh! I didn't expect you to be here so early.", "Surprised"),
                new("Sometimes the smallest choices end up changing everything.", "Thoughtful"),
                new("Good morning, everyone! Today is going to be a wonderful day.", "Cheerful"),
                new("I'm sorry. I know this isn't the news you were hoping for.", "Gentle"),
            ],
        },
        new()
        {
            Id = "lighthouse-keeper",
            Title = "The Lighthouse Keeper",
            Length = "Extended",
            Description = "About three minutes of narration. Longer recordings give cloning engines the most detail.",
            Tips = [.. CommonTips, "Take a sip of water before you start, and pause briefly between paragraphs."],
            Paragraphs =
            [
                new("Long ago, on a rocky island at the edge of the northern sea, there stood a lighthouse painted white and red. Its keeper was a patient woman named Mara, who had tended the great lamp for nearly thirty years."),
                new("Every evening, just before sunset, Mara climbed the one hundred and twelve steps of the spiral staircase. She polished the brass, trimmed the wick, and checked the clockwork that turned the heavy lens. When the light finally blazed to life, it swept across the dark water like a steady, golden arm."),
                new("Ships of every size depended on that beam: fishing boats returning late with their nets full, cargo vessels carrying grain and timber, and once, a tiny sailboat piloted by two very lost travelers who had badly misjudged the tide."),
                new("One winter night, a fierce storm rolled in from the west. The wind howled through the cracks in the walls, and waves crashed so high that salt spray rattled against the windows at the very top of the tower. Then, without warning, the clockwork jammed. The light stopped turning."),
                new("Mara knew exactly what that meant. A beam that does not move can be mistaken for a star, or for nothing at all. Somewhere out in the darkness, a ship might be heading straight for the rocks."),
                new("She did not panic. She wrapped a scarf around her neck, lit a lantern, and began to turn the lens by hand. Hour after hour, her arms ached and her fingers grew numb, but she kept the rhythm: push, pause, push, pause, as steady as a heartbeat."),
                new("At dawn, the storm finally broke. Through the thinning clouds, Mara spotted a battered freighter anchored safely in the harbor. Its captain later sent her a letter that simply said, \"Thank you. We saw your light.\""),
                new("Mara framed that letter and hung it beside the staircase. Whenever new keepers asked her about the job, she would point to it and smile. \"The work is quiet,\" she would tell them, \"but it is never small.\""),
            ],
        },
    ];

    public VoiceScript? Find(string? id) => All.FirstOrDefault(s => string.Equals(s.Id, id, StringComparison.OrdinalIgnoreCase));
}
