import rogan from "../assets/podcast-covers/rogan.webp";
import fridman from "../assets/podcast-covers/fridman.webp";
import williamson from "../assets/podcast-covers/williamson.webp";
import ferriss from "../assets/podcast-covers/ferriss.webp";
import bartlett from "../assets/podcast-covers/bartlett.webp";
import obrien from "../assets/podcast-covers/obrien.webp";
import "./podcast-covers.css";

const PODCASTS = [
  { show: "The Joe Rogan Experience", host: "Joe Rogan", guest: "Elon Musk", hook: "Elon Musk on Rogan", coverWallLabel: "Rogan × Musk", id: "7qZl_5xHoBw", art: rogan },
  { show: "Lex Fridman Podcast", host: "Lex Fridman", guest: "Mark Zuckerberg", hook: "Inside the metaverse", id: "MVYrJJNdrEg", art: fridman },
  { show: "Modern Wisdom", host: "Chris Williamson", guest: "Naval Ravikant", hook: "44 harsh truths", coverWallLabel: "Williamson × Naval", id: "KyfUysrNaco", art: williamson },
  { show: "The Tim Ferriss Show", host: "Tim Ferriss", guest: "Andrew Huberman", hook: "The performance playbook", id: "wGG3WRJuPUE", art: ferriss },
  { show: "The Diary of a CEO", host: "Steven Bartlett", guest: "Simon Sinek", hook: "What real friendship looks like", coverWallLabel: "Bartlett × Sinek", id: "sIRLxjw9hAk", art: bartlett },
  { show: "Conan O’Brien Needs a Friend", host: "Conan O’Brien", guest: "Ken Burns", hook: "A conversation with Ken Burns", id: "PSmSpuAHEEg", art: obrien },
];

export function MobilePodcastCoverWall() {
  return (
    <div className="sv-hero-cover-wall" data-testid="mobile-cover-wall">
      <ul aria-label="Illustrated podcast cover examples">
        {PODCASTS.map((podcast) => "coverWallLabel" in podcast ? (
          <li key={podcast.id}>
            <a
              href={`https://www.youtube.com/watch?v=${podcast.id}`}
              target="_blank"
              rel="noreferrer"
              aria-label={`${podcast.host} and ${podcast.guest}: watch the original on YouTube (opens in a new tab)`}
            >
              <img src={podcast.art} alt="" width={360} height={640} loading="lazy" decoding="async" />
              <span>{podcast.coverWallLabel}</span>
            </a>
          </li>
        ) : null)}
      </ul>
      <p>Cover studies · Not Virality exports</p>
    </div>
  );
}

export function PodcastCovers() {
  return (
    <section className="sv-section sv-podcast-covers" id="podcast-covers" aria-labelledby="podcast-covers-title">
      <div className="sv-container">
        <div className="sv-podcast-heading">
          <div>
            <p>THUMBNAIL EXAMPLES</p>
            <h2 id="podcast-covers-title">Podcast covers</h2>
          </div>
          <span>Illustrated 9:16 covers · Open the originals on YouTube</span>
        </div>
        <div className="sv-podcast-grid">
          {PODCASTS.map(({ show, host, guest, hook, id, art }) => (
            <a className="sv-podcast-card" key={id} href={`https://www.youtube.com/watch?v=${id}`}
              target="_blank" rel="noreferrer"
              aria-label={`${show}: ${guest}. Watch the original on YouTube (opens in a new tab)`}>
              <div className="sv-podcast-art">
                <img src={art} alt="" loading="lazy" decoding="async" width={360} height={640} />
                <span className="sv-podcast-person sv-podcast-host" aria-hidden="true">{host}</span>
                <span className="sv-podcast-person sv-podcast-guest" aria-hidden="true">{guest}</span>
              </div>
              <div className="sv-podcast-hook">
                <strong>{hook}</strong>
                <span aria-hidden="true">↗</span>
              </div>
              <span className="sv-podcast-show">{show}</span>
            </a>
          ))}
        </div>
        <p className="sv-podcast-credit">Independent cover studies inspired by the linked YouTube videos. Not endorsements or Virality exports.</p>
      </div>
    </section>
  );
}
