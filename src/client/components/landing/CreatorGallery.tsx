import creatorCollageImg from "../../assets/hero-creator-collage.jpg";

const CREATORS = [
  "IShowSpeed",
  "Kai Cenat",
  "Andrew Huberman",
  "Tfue",
  "CaseOh",
  "Joe Rogan",
  "Crime Junkie",
  "Call Her Daddy"
] as const;

export function CreatorGallery() {
  return (
    <aside className="sv-creator-gallery" data-testid="creator-gallery" aria-label="Illustrative creator gallery">
      <div className="sv-creator-gallery-heading">
        <span>Streams and podcasts that inspire great clips</span>
        <span>AI generated illustrations · not affiliated</span>
      </div>
      <div className="sv-creator-gallery-grid">
        {CREATORS.map((name, index) => (
          <div className="sv-creator-gallery-card" key={name}>
            <div
              className="sv-creator-gallery-portrait"
              role="img"
              aria-label={`AI generated illustration of ${name}`}
              style={{
                backgroundImage: `url(${creatorCollageImg})`,
                backgroundPosition: `${(index % 4) * (100 / 3)}% ${index < 4 ? 0 : 100}%`
              }}
            />
            <span className="sv-creator-gallery-name">{name}</span>
          </div>
        ))}
      </div>
    </aside>
  );
}
