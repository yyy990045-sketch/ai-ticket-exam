-- Analysis metadata: actual model version returned by the provider.
ALTER TABLE analyses ADD COLUMN actual_model TEXT;
ALTER TABLE analyses ADD COLUMN request_hash TEXT;
ALTER TABLE analyses ADD COLUMN response_hash TEXT;
ALTER TABLE analyses ADD COLUMN usage TEXT;
